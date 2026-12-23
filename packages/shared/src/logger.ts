// Journalisation structurée (TASKS.md 8.2), à l'écart de l'index principal —
// au même titre que `crypto.ts` : `pino` est du Node, et `apps/web` importe
// `@sentinel/shared` jusque dans le navigateur (voir index.ts). Un import
// accidentel depuis le frontend échouerait au chargement plutôt qu'à la
// compilation ; `./logger` n'existe donc que comme sous-chemin explicite.
//
// Une seule fabrique pour `apps/api` et `apps/ingest` : le niveau vient de
// `LOG_LEVEL` (déjà validé par le schéma Zod de chacun, jusqu'ici sans effet),
// le nom du service distingue leurs journaux une fois mêlés dans la même
// sortie Docker, et l'horodatage est en UTC, comme les colonnes
// `deviceTime`/`serverTime`.

import pino from 'pino';
import type { Logger } from 'pino';

export type LogLevel = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace';

const LEVELS: readonly LogLevel[] = ['fatal', 'error', 'warn', 'info', 'debug', 'trace'];

function isLogLevel(value: string | undefined): value is LogLevel {
  return value !== undefined && (LEVELS as readonly string[]).includes(value);
}

/**
 * Le niveau se lit directement dans `process.env.LOG_LEVEL`, pas dans l'objet
 * `env` validé de chaque service.
 *
 * Le schéma Zod de chaque service (`apps/api/src/env.ts`,
 * `apps/ingest/src/env.ts`) valide `LOG_LEVEL` **en même temps que**
 * `DATABASE_URL` et `JWT_SECRET`, dans un seul objet requis au complet.
 * L'importer depuis ce module — chargé par la quasi-totalité de la source, y
 * compris ce que les tests unitaires exercent sans base ni secret —
 * ferait échouer `pnpm test` sur un dépôt fraîchement cloné (voir
 * `vitest.config.mts` : « doit rester exécutable sans Docker »). Le niveau
 * invalide ou absent retombe sur `'info'`, le même défaut que le schéma Zod ;
 * un `LOG_LEVEL` réellement invalide est de toute façon arrêté au démarrage
 * par ce schéma, avant que `createLogger` ne soit jamais appelé en production.
 */
export function createLogger(
  service: string,
  level: string | undefined = process.env.LOG_LEVEL,
): Logger {
  return pino({
    level: isLogLevel(level) ? level : 'info',
    base: { service },
    timestamp: pino.stdTimeFunctions.isoTime,
    // Filet de sécurité, pas la garantie : une position ne doit jamais
    // apparaître en clair dans un journal `info`, et cela reste d'abord une
    // discipline du code appelant — jamais passer une trame ou ses champs à
    // `logger.*`. Ces chemins ne couvrent que les fuites de secrets les plus
    // probables si quelqu'un, un jour, journalise un objet entier par
    // inadvertance.
    redact: {
      paths: [
        'password',
        'token',
        'refreshToken',
        'req.headers.authorization',
        'req.headers.cookie',
      ],
      censor: '[retiré]',
    },
    serializers: {
      err: pino.stdSerializers.err,
    },
  });
}
