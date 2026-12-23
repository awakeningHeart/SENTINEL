// Routeur de l'adaptateur HTTP — les points d'entrée exposés aux terminaux.
//
// Ordre des middlewares, qui n'est pas indifférent :
//   1. `deviceAuth`, sur le seul en-tête : une requête non authentifiée est
//      écartée avant tout décodage de corps ;
//   2. `express.json`, borné en taille ;
//   3. `rateLimit`, qui a besoin du corps décodé pour compter les positions.

import express, { Router } from 'express';
import type { Request } from 'express';

import type { Authenticator } from '../../devices/authenticator';
import type { RateLimiter } from '../../devices/rate-limit';
import type { MessageIngestor } from '../../messages/ingest-messages';
import type { PositionIngestor } from '../../positions/ingest-positions';
import { deviceAuth, rateLimit } from './middleware';

/**
 * Taille maximale d'un lot. Une remontée différée est volumineuse, mais elle
 * reste faite de trames courtes (PRD.md §2 F1) : au-delà, c'est une erreur ou
 * un abus, pas un rattrapage.
 */
const MAX_BODY = '512kb';

/** Coût d'une requête : une position, ou autant que le lot en contient. */
function positionCost(req: Request): number {
  return Array.isArray(req.body) ? req.body.length : 1;
}

/**
 * Taille maximale d'un message : un code et deux cents caractères.
 *
 * Bien plus étroite que celle d'un lot de positions, et volontairement : rien ne
 * justifie qu'un message tactique pèse plus de quelques centaines d'octets.
 */
const MAX_MESSAGE_BODY = '8kb';

export function createIngestRouter(deps: {
  authenticator: Authenticator;
  limiter: RateLimiter;
  ingestPositions: PositionIngestor;
  ingestMessages: MessageIngestor;
}): Router {
  const router = Router();

  router.use(deviceAuth(deps.authenticator));

  router.post(
    '/positions',
    express.json({ limit: MAX_BODY }),
    rateLimit(deps.limiter, positionCost),
    (req, res, next) => {
      // `device` est garanti par `deviceAuth`, monté plus haut.
      const device = req.device;
      if (!device) {
        next(new Error('route atteinte sans authentification de terminal'));
        return;
      }

      void deps
        .ingestPositions(req.body, device)
        .then((outcome) => {
          // 202 et non 201 : le lot est enregistré, mais son exploitation
          // — temps réel, moteur d'alertes — se poursuit sans le terminal.
          res.status(202).json(outcome);
        })
        .catch(next);
    },
  );

  /**
   * `POST /ingest/messages` — sens véhicule → PC (PRD.md §2 F4).
   *
   * Le coût compté par le limiteur est de **une unité**, comme une position : la
   * réserve de rafale sert les remontées différées de trames, et un terminal qui
   * émettrait des messages à ce rythme signalerait un défaut, pas une opération.
   */
  router.post(
    '/messages',
    express.json({ limit: MAX_MESSAGE_BODY }),
    rateLimit(deps.limiter, () => 1),
    (req, res, next) => {
      const device = req.device;
      if (!device) {
        next(new Error('route atteinte sans authentification de terminal'));
        return;
      }

      void deps
        .ingestMessages(req.body, device)
        .then((outcome) => {
          // 202, comme pour les positions : le message est enregistré, sa prise
          // en compte par le poste de commandement ne dépend plus du terminal.
          res.status(202).json(outcome);
        })
        .catch(next);
    },
  );

  return router;
}
