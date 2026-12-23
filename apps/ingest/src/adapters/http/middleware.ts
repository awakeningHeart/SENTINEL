// Middlewares de l'adaptateur HTTP : authentification du terminal, puis
// limitation de débit. Ils ne font que traduire en HTTP les décisions prises
// dans `src/devices`, qui ne connaît ni Express ni requête.

import type { NextFunction, Request, RequestHandler, Response } from 'express';

import type { Authenticator, AuthFailure } from '../../devices/authenticator';
import type { RateLimiter } from '../../devices/rate-limit';
import { logger } from '../../logger';

/** En-tête portant la clé de terminal (ARCHITECTURE.md §4). */
export const DEVICE_KEY_HEADER = 'x-device-key';

/**
 * Réponse unique à tout échec d'authentification.
 *
 * Ni le motif, ni la moindre nuance de formulation : une réponse qui
 * distinguerait « clé inconnue » de « clé révoquée » permettrait de découvrir,
 * préfixe par préfixe, quels terminaux existent (SECURITY.md §5).
 */
const UNAUTHORIZED_BODY = { error: 'clé de terminal invalide ou absente' };

/** Journalisé, jamais renvoyé. Le préfixe est public, la clé ne l'est jamais. */
function logRejection(reason: AuthFailure, prefix: string | null, ip: string | undefined): void {
  logger.warn({ reason, prefix, ip }, 'clé refusée');
}

/**
 * Authentifie le terminal et pose son identifiant sur la requête.
 *
 * Placé avant toute lecture du corps : une requête non authentifiée ne doit
 * pas coûter un décodage JSON.
 */
export function deviceAuth(authenticator: Authenticator): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const header = req.get(DEVICE_KEY_HEADER);

    void authenticator
      .authenticate(header)
      .then((result) => {
        if (!result.ok) {
          logRejection(result.reason, result.prefix, req.ip);
          res.status(401).json(UNAUTHORIZED_BODY);
          return;
        }

        req.device = { id: result.deviceId, keyPrefix: result.prefix };
        next();
      })
      .catch(next);
  };
}

/**
 * Applique le plafond du terminal, en positions et non en requêtes.
 *
 * `cost` est calculé sur le corps déjà décodé : un lot de trente points
 * consomme trente jetons.
 */
export function rateLimit(limiter: RateLimiter, cost: (req: Request) => number): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const device = req.device;
    if (!device) {
      // Signe d'un montage incorrect des middlewares, pas d'une requête
      // fautive : mieux vaut une erreur franche qu'un plafond contourné.
      next(new Error('rateLimit doit être monté après deviceAuth'));
      return;
    }

    const decision = limiter.consume(device.id, Math.max(1, cost(req)));

    if (decision.allowed) {
      res.setHeader('X-RateLimit-Remaining', String(decision.remaining));
      next();
      return;
    }

    if (decision.reason === 'BATCH_TOO_LARGE') {
      logger.warn(
        { prefix: device.keyPrefix, capacity: decision.capacity },
        'lot refusé : au-delà de la réserve',
      );
      res.status(413).json({
        error: `lot trop volumineux : ${decision.capacity} positions au maximum`,
      });
      return;
    }

    // SECURITY.md §2 : « au-delà → rejet + alerte système ». Le moteur
    // d'alertes n'existe qu'en phase 5 ; d'ici là, la trace journalisée est
    // le signal.
    logger.warn(
      { prefix: device.keyPrefix, retryAfterSeconds: decision.retryAfterSeconds },
      'débit dépassé',
    );
    res.setHeader('Retry-After', String(decision.retryAfterSeconds));
    res.status(429).json({ error: 'débit dépassé pour ce terminal' });
  };
}
