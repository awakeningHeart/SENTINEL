// Composition du service d'ingestion avec ses dépendances réelles.
//
// Extrait de `index.ts`, qui ne fait plus qu'ouvrir le port : les tests
// d'intégration montent ainsi *le* service, et non une copie de son câblage
// qui dériverait sans que rien ne le signale.

import { createIngestMessageSchema, createPositionFrameSchema } from '@sentinel/shared';
import { DEVICE_KEY_PREFIX_LENGTH } from '@sentinel/shared/crypto';
import type { Express } from 'express';

import { createApp } from './app';
import { createDeviceAuthenticator } from './devices/authenticator';
import { createRateLimiter } from './devices/rate-limit';
import { findDeviceByPrefix } from './devices/repository';
import { createMessageIngestor } from './messages/ingest-messages';
import { storeMessage } from './messages/repository';
import { createPositionIngestor } from './positions/ingest-positions';
import { recordDeadLetters, storePositions } from './positions/repository';

export type ServiceOptions = {
  ratePerMinute: number;
  burst: number;
  /**
   * Horloge du service. Injectable pour qu'un test puisse se placer aux bornes
   * de la fenêtre de fraîcheur sans attendre 48 heures.
   */
  now?: () => Date;
};

export function createIngestService(options: ServiceOptions): Express {
  const now = options.now ?? ((): Date => new Date());

  return createApp({
    authenticator: createDeviceAuthenticator({
      findDeviceByPrefix,
      prefixLength: DEVICE_KEY_PREFIX_LENGTH,
    }),
    limiter: createRateLimiter({
      ratePerMinute: options.ratePerMinute,
      burst: options.burst,
    }),
    ingestPositions: createPositionIngestor({
      // L'horloge est lue à chaque trame : la fenêtre de fraîcheur glisse avec
      // le temps, elle n'est pas figée au démarrage du service.
      frameSchema: createPositionFrameSchema({ now }),
      storePositions,
      recordDeadLetters,
    }),
    ingestMessages: createMessageIngestor({
      messageSchema: createIngestMessageSchema({ now }),
      storeMessage,
      recordDeadLetters,
      now,
    }),
  });
}
