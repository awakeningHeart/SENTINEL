// Service d'ingestion des terminaux — port 4001, isolé de l'API.
//
// Ce fichier n'ouvre que le port : la composition du service est dans
// `service.ts`, montée à l'identique par les tests d'intégration.

import { env } from './env';
import { logger } from './logger';
import { createIngestService } from './service';

const app = createIngestService({
  ratePerMinute: env.INGEST_RATE_LIMIT_PER_MIN,
  burst: env.INGEST_RATE_LIMIT_BURST,
});

const server = app.listen(env.INGEST_PORT, () => {
  logger.info(
    {
      port: env.INGEST_PORT,
      env: env.NODE_ENV,
      ratePerMinute: env.INGEST_RATE_LIMIT_PER_MIN,
      burst: env.INGEST_RATE_LIMIT_BURST,
    },
    "à l'écoute",
  );
});

// Sans cela, un port déjà pris produit une trace d'exécution brute où la
// cause réelle est noyée.
server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') {
    logger.fatal(
      { port: env.INGEST_PORT },
      'port déjà occupé — libérez-le ou changez INGEST_PORT dans .env',
    );
    process.exit(1);
  }

  throw error;
});
