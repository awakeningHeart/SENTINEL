// Erreurs HTTP et leur traduction en réponse.
//
// SECURITY.md §5 : « les erreurs n'exposent jamais de charge utile brute au
// client ». Le diagnostic reste dans les journaux, l'appelant reçoit un code
// et une phrase stable.
//
// `code` est destiné au programme, `message` à l'humain. Le frontend distingue
// « jeton expiré » de « permission refusée » sur le code, jamais sur le texte :
// une reformulation ne doit pas casser la reconnexion automatique.

import type { ErrorCode } from '@sentinel/shared';
import type { NextFunction, Request, Response } from 'express';

import { logger } from '../logger';

/**
 * Codes rendus au client.
 *
 * Déclarés dans `@sentinel/shared` depuis la phase 7 : le frontend s'appuie
 * dessus pour distinguer un jeton expiré d'une session morte, et deux listes
 * parallèles auraient fini par diverger en silence.
 */
export type { ErrorCode };

export class HttpError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  /** Détails renvoyés au client. Ne doit contenir aucune donnée d'autrui. */
  readonly details: unknown;
  /**
   * Complément journalisé et **jamais** renvoyé : motif exact d'un refus,
   * identifiant visé, nom de compte. C'est ce qui permet d'écrire une réponse
   * volontairement vague sans perdre le diagnostic.
   */
  readonly logDetail: string | undefined;

  constructor(
    status: number,
    code: ErrorCode,
    message: string,
    options: { details?: unknown; logDetail?: string } = {},
  ) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.details = options.details;
    this.logDetail = options.logDetail;
  }
}

export const badRequest = (message = 'requête invalide', logDetail?: string): HttpError =>
  new HttpError(400, 'BAD_REQUEST', message, { logDetail });

export const unauthenticated = (
  code: Extract<ErrorCode, 'UNAUTHENTICATED' | 'TOKEN_EXPIRED' | 'INVALID_CREDENTIALS'>,
  message: string,
  logDetail?: string,
): HttpError => new HttpError(401, code, message, { logDetail });

export const forbidden = (
  code: Extract<ErrorCode, 'FORBIDDEN' | 'PASSWORD_CHANGE_REQUIRED' | 'ACCOUNT_DISABLED'>,
  message: string,
  logDetail?: string,
): HttpError => new HttpError(403, code, message, { logDetail });

export const notFound = (message = 'ressource introuvable', logDetail?: string): HttpError =>
  new HttpError(404, 'NOT_FOUND', message, { logDetail });

/** Erreur telle que la produit `body-parser` : corps illisible ou hors gabarit. */
type BodyParserError = Error & { status?: number; statusCode?: number; type?: string };

/**
 * Gestionnaire terminal. Monté en dernier, après toutes les routes.
 *
 * Rien de ce qui vient d'`error.message` ne part vers le client sans être
 * passé par un `HttpError` : le message d'une erreur inattendue peut contenir
 * un fragment de requête SQL, un chemin de fichier ou une valeur de colonne.
 */
export function errorHandler(
  error: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (error instanceof HttpError) {
    const context = { method: req.method, path: req.path, code: error.code };

    if (error.status >= 500) {
      logger.error({ ...context, detail: error.logDetail }, 'erreur');
    } else if (error.logDetail !== undefined) {
      logger.warn({ ...context, detail: error.logDetail }, 'requête refusée');
    }

    res.status(error.status).json({
      error: error.message,
      code: error.code,
      ...(error.details === undefined ? {} : { details: error.details }),
    });
    return;
  }

  const parserError = error as BodyParserError;
  const status = parserError.status ?? parserError.statusCode ?? 500;

  if (status >= 400 && status < 500) {
    // Le message de `body-parser` recopie le fragment de corps fautif — où
    // peut figurer un mot de passe. Seul le type est journalisé.
    logger.warn(
      { status, type: parserError.type ?? parserError.name },
      'requête rejetée par le lecteur de corps',
    );
    res.status(status).json({ error: 'requête invalide', code: 'BAD_REQUEST' });
    return;
  }

  logger.error({ err: error, method: req.method, path: req.path }, 'erreur non rattrapée');
  res.status(500).json({ error: 'erreur interne', code: 'INTERNAL' });
}

/**
 * Enveloppe un gestionnaire asynchrone.
 *
 * Express 4 n'attend pas les promesses : un `await` qui rejette dans une route
 * produit un `unhandledRejection` et une requête qui reste ouverte jusqu'au
 * délai d'expiration du client, sans aucune réponse ni trace utile.
 */
export function handle(
  fn: (req: Request, res: Response) => Promise<void>,
): (req: Request, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    fn(req, res).catch(next);
  };
}
