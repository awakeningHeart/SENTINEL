// Serveur API — REST + Socket.IO, port 4000.
//
// Ce fichier n'ouvre que le port : la composition du service est dans
// `service.ts` pour le REST et `realtime/service.ts` pour le temps réel,
// montées à l'identique par les tests d'intégration.
//
// Le serveur HTTP est créé explicitement plutôt que laissé à `app.listen()` :
// Socket.IO s'y greffe, de sorte que REST et WebSocket partagent le même port
// (ARCHITECTURE.md §4 — le poste de commandement n'expose qu'un service).

import { createServer } from 'node:http';

import { env } from './env';
import { DEFAULT_AGGREGATE_LOOKBACK_DAYS, createRetentionJob } from './jobs/retention';
import { createRetentionScheduler } from './jobs/retention-scheduler';
import { createAlertScheduler } from './jobs/scheduler';
import { logger } from './logger';
import { createRetentionRepository } from './modules/retention/repository';
import { createRealtimeService } from './realtime/service';
import { createApiService } from './service';

const { app, tokens, scopeResolver, alertPublisher } = await createApiService({
  jwtSecret: env.JWT_SECRET,
  webOrigin: env.WEB_ORIGIN,
  accessTtlMinutes: env.AUTH_ACCESS_TTL_MINUTES,
  refreshTtlDays: env.AUTH_REFRESH_TTL_DAYS,
  lockoutThreshold: env.AUTH_LOCKOUT_THRESHOLD,
  lockoutMinutes: env.AUTH_LOCKOUT_MINUTES,
  unitScopeTtlMs: env.AUTH_UNIT_SCOPE_TTL_SECONDS * 1_000,
  rateLimit: {
    global: { ratePerMinute: env.API_RATE_LIMIT_PER_MIN, burst: env.API_RATE_LIMIT_BURST },
    login: { ratePerMinute: env.AUTH_RATE_LIMIT_PER_MIN, burst: env.AUTH_RATE_LIMIT_BURST },
  },
});

const server = createServer(app);

const realtime = await createRealtimeService({
  httpServer: server,
  tokens,
  scopeResolver,
  alertPublisher,
  webOrigin: env.WEB_ORIGIN,
  databaseUrl: env.DATABASE_URL,
  // Le message seul, jamais la charge : une trame de position n'a rien à faire
  // dans un journal.
  onError: (error) => {
    logger.error({ err: error }, 'temps réel');
  },
});

/**
 * Balayage des règles par absence, toutes les minutes (TASKS.md 5.2).
 *
 * Démarré après le temps réel : le moteur qu'il réveille diffuse ses alertes
 * par le publieur, qui n'est branché qu'une fois le serveur Socket.IO monté.
 * L'inverse ouvrirait des alertes correctes que personne ne verrait arriver.
 */
const scheduler = createAlertScheduler({
  connectionString: env.DATABASE_URL,
  onTick: () => realtime.alerts.tick(),
  onError: (error) => {
    logger.error({ err: error }, "moteur d'alertes");
  },
});

await scheduler.start();

/**
 * Purge de rétention et agrégats quotidiens, une fois par nuit (TASKS.md 8.4).
 *
 * Indépendant du temps réel et du balayage d'alertes — aucun des deux ne
 * publie quoi que ce soit issu de cette tâche — donc démarré sans ordre
 * imposé vis-à-vis d'eux.
 */
const retentionJob = createRetentionJob({
  repository: createRetentionRepository(),
  retentionDays: env.POSITION_RETENTION_DAYS,
  aggregateLookbackDays: DEFAULT_AGGREGATE_LOOKBACK_DAYS,
});

const retentionScheduler = createRetentionScheduler({
  connectionString: env.DATABASE_URL,
  onTick: async () => {
    const result = await retentionJob.run();
    // Des comptes, jamais des positions : rien ici n'expose une coordonnée
    //.
    logger.info(result, 'purge de rétention');
  },
  onError: (error) => {
    logger.error({ err: error }, 'purge de rétention');
  },
});

await retentionScheduler.start();

server.listen(env.API_PORT, () => {
  logger.info(
    {
      port: env.API_PORT,
      env: env.NODE_ENV,
      accessTtlMinutes: env.AUTH_ACCESS_TTL_MINUTES,
      refreshTtlDays: env.AUTH_REFRESH_TTL_DAYS,
      webOrigin: env.WEB_ORIGIN,
      rateLimitPerMin: env.API_RATE_LIMIT_PER_MIN,
      authRateLimitPerMin: env.AUTH_RATE_LIMIT_PER_MIN,
      positionRetentionDays: env.POSITION_RETENTION_DAYS,
    },
    "à l'écoute — Socket.IO branché, moteur d'alertes en balayage toutes les minutes, " +
      'purge de rétention chaque nuit',
  );
});

// Sans cela, un port déjà pris produit une trace d'exécution brute où la
// cause réelle est noyée.
server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') {
    logger.fatal(
      { port: env.API_PORT },
      'port déjà occupé — libérez-le ou changez API_PORT dans .env',
    );
    process.exit(1);
  }

  throw error;
});

/**
 * Arrêt propre.
 *
 * La connexion `LISTEN` est permanente, et pg-boss en tient plusieurs : sans
 * fermeture explicite, un redémarrage en laisse derrière lui à chaque fois,
 * jusqu'à épuiser les connexions de PostgreSQL. `tsx watch`, qui relance le
 * processus à chaque sauvegarde, y arriverait en une matinée.
 *
 * Les ordonnanceurs en premier : arrêter le temps réel avant eux laisserait un
 * balayage en cours ouvrir des alertes que plus personne ne diffuserait.
 */
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void Promise.all([scheduler.stop(), retentionScheduler.stop()])
      .catch(() => undefined)
      .then(() => realtime.close())
      .finally(() => process.exit(0));
  });
}
