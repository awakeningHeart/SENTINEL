// Limitation de débit par adresse (SECURITY.md §4, TASKS.md 8.1).
//
// Le seau à jetons vient de `@sentinel/shared` : c'est celui des terminaux,
// éprouvé en phase 2. Seule la clé change — une adresse IP au lieu d'un numéro
// de série — et le coût vaut toujours un.
//
// Ce que cette limite protège n'est pas la bande passante : c'est PostgreSQL.
// Une requête d'historique parcourt des dizaines de milliers de points ; un
// client en boucle, même authentifié et dans son périmètre, met le poste de
// commandement à genoux sans jamais violer une permission. La limite est donc
// posée **avant** l'authentification, parce qu'un anonyme coûte déjà un
// argon2id sur `/auth/login`.
//
// Aucune dépendance ajoutée pour cela. `express-rate-limit` ferait le même
// travail, mais nous avions déjà le seau et ses tests ; ce fichier n'est que le
// raccordement à Express.

import { createRateLimiter } from '@sentinel/shared';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

import { HttpError } from '../http/errors';

export type RateLimitOptions = {
  /** Débit soutenu, en requêtes par minute et par adresse. */
  ratePerMinute: number;
  /** Réserve : le nombre de requêtes tolérées d'un coup après une accalmie. */
  burst: number;
  /** Horloge, en millisecondes. Injectable pour éprouver le rétablissement. */
  now?: () => number;
  /**
   * Ce qui identifie l'appelant. Par défaut son adresse.
   *
   * `req.ip` dépend de `trust proxy` : le poste de commandement place l'API
   * derrière son proxy inverse, et sans ce réglage toutes les requêtes
   * porteraient l'adresse du proxy — un seul seau pour tout le monde. La
   * contrepartie est écrite dans SECURITY.md §4 : un client qui parlerait
   * **directement** à l'API pourrait forger `X-Forwarded-For` et changer de
   * seau à volonté. C'est la raison pour laquelle le port 4000 n'est pas exposé.
   */
  keyOf?: (req: Request) => string;
};

const byAddress = (req: Request): string => req.ip ?? 'inconnue';

export function createRateLimit(options: RateLimitOptions): RequestHandler {
  const limiter = createRateLimiter({
    ratePerMinute: options.ratePerMinute,
    burst: options.burst,
    ...(options.now ? { now: options.now } : {}),
  });

  const keyOf = options.keyOf ?? byAddress;

  return (req: Request, res: Response, next: NextFunction): void => {
    const decision = limiter.consume(keyOf(req), 1);

    if (decision.allowed) {
      next();
      return;
    }

    // `BATCH_TOO_LARGE` est impossible ici — le coût vaut un, la réserve au
    // moins un — mais le type l'inclut : une seconde vaut mieux qu'un `as`.
    const retryAfter = decision.reason === 'RATE' ? decision.retryAfterSeconds : 60;
    res.setHeader('Retry-After', String(retryAfter));

    // Volontairement sans `logDetail` : journaliser chaque refus offrirait à
    // qui inonde l'API de quoi inonder aussi le disque. Le débit dépassé se
    // constate sur les compteurs, pas ligne à ligne.
    next(
      new HttpError(429, 'RATE_LIMITED', 'trop de requêtes, patientez quelques instants', {
        details: { retryAfterSeconds: retryAfter },
      }),
    );
  };
}
