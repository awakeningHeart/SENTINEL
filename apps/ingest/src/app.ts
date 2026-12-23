// Assemblage du service d'ingestion.
//
// Séparé de `index.ts`, qui ouvre le port : une application construite à
// partir de dépendances injectées se teste sans réseau ni base de données.

import express from 'express';
import type { Express, NextFunction, Request, Response } from 'express';
import helmet from 'helmet';

import type { Authenticator } from './devices/authenticator';
import type { RateLimiter } from './devices/rate-limit';
import { logger } from './logger';
import type { MessageIngestor } from './messages/ingest-messages';
import type { PositionIngestor } from './positions/ingest-positions';
import { createIngestRouter } from './adapters/http/router';

/**
 * Erreur telle que la produit `body-parser` : elle porte le code HTTP qui
 * convient (400 pour un corps illisible, 413 pour un corps trop gros).
 */
type HttpError = Error & { status?: number; statusCode?: number; type?: string };

export type AppDependencies = {
  authenticator: Authenticator;
  limiter: RateLimiter;
  ingestPositions: PositionIngestor;
  ingestMessages: MessageIngestor;
};

export function createApp(deps: AppDependencies): Express {
  const app = express();

  // Le service est destiné à vivre derrière un proxy sur le réseau des
  // terminaux : sans cela, toutes les tentatives paraîtraient venir de la même
  // adresse dans les journaux de refus.
  app.set('trust proxy', true);
  // N'annonce pas la pile technique employée à un réseau exposé.
  app.disable('x-powered-by');

  /*
   * En-têtes de sécurité (SECURITY.md §4, TASKS.md 8.1).
   *
   * Un terminal n'est pas un navigateur : aucun de ces en-têtes ne changera
   * quoi que ce soit à son comportement. Ils sont posés parce que ce service
   * est le **seul** exposé au réseau des terminaux (SECURITY.md §4), donc le
   * premier qu'on atteindra depuis un navigateur le jour où quelqu'un s'y
   * branche — et parce qu'aucune CORS n'est déclarée ici : rien, dans ce
   * service, n'est destiné à être lu par une page web.
   */
  app.use(helmet());

  app.get('/health', (_req, res) => {
    res.json({ service: 'ingest', status: 'ok', time: new Date().toISOString() });
  });

  app.use('/ingest', createIngestRouter(deps));

  // SECURITY.md §5 : une erreur ne renvoie jamais de détail interne. Le
  // diagnostic reste dans les journaux, le client reçoit un code.
  app.use((error: HttpError, _req: Request, res: Response, _next: NextFunction) => {
    const status = error.status ?? error.statusCode ?? 500;

    if (status >= 400 && status < 500) {
      // Corps illisible ou hors gabarit : la faute est au client. Seul le type
      // de l'erreur est journalisé, jamais son message — celui de `body-parser`
      // recopie le fragment de corps fautif, où peuvent figurer des
      // coordonnées.
      logger.warn({ status, type: error.type ?? error.name }, 'requête rejetée');
      res.status(status).json({ error: 'requête invalide' });
      return;
    }

    logger.error({ errorType: error.name }, 'erreur non rattrapée');
    res.status(500).json({ error: 'erreur interne' });
  });

  return app;
}
