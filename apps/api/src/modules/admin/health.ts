// `GET /admin/health` — tableau de bord santé (TASKS.md 3.8, PRD.md §2 F7).
//
// À ne pas confondre avec `GET /health`, monté à la racine et ouvert : celui-ci
// dit seulement que le service répond, ce dont la supervision a besoin sans
// détenir de compte. Le tableau de bord détaillé, lui, dit combien de terminaux
// se taisent et combien de trames ont été rejetées — c'est une information sur
// l'état du dispositif, réservée (`read health` : `ADMIN` et `COMMANDANT`).
//
// Aucune donnée opérationnelle n'y figure : ni position, ni indicatif, ni nom
// d'unité. Des compteurs et des volumes. Un tableau de bord qui laisserait
// filtrer une position deviendrait une porte dérobée sur la flotte, ouverte au
// prétexte de la supervision.
//
// **Une base injoignable n'est pas une erreur 500 ici.** C'est précisément ce que
// le tableau de bord doit pouvoir afficher : `reachable: false` et des compteurs
// à zéro. Répondre 500 rendrait l'écran de supervision inutilisable au moment
// exact où l'on en a besoin.

import { getDb } from '@sentinel/db';
import type { HealthReport } from '@sentinel/shared';
import { DEVICE_SILENT_AFTER_MS, INGEST_RATE_WINDOW_MS } from '@sentinel/shared';
import { Router } from 'express';
import type { RequestHandler } from 'express';

import { handle } from '../../http/errors';
import { logger } from '../../logger';
import { requirePermission } from '../../middleware/require-permission';

/** Chiffres bruts, tels qu'ils sortent de la base. */
export type HealthSnapshot = {
  sizeBytes: number;
  estimatedPositions: number;
  devicesTotal: number;
  devicesActive: number;
  devicesRevoked: number;
  positionsInWindow: number;
  lastPositionAt: Date | null;
  deadLetterTotal: number;
  deadLetterLast24h: number;
  deadLetterLastAt: Date | null;
};

export type HealthRepository = {
  snapshot(now: Date): Promise<HealthSnapshot>;
};

export function createHealthRepository(): HealthRepository {
  return {
    async snapshot(now: Date): Promise<HealthSnapshot> {
      const db = getDb();
      const silentBefore = new Date(now.getTime() - DEVICE_SILENT_AFTER_MS);
      const windowStart = new Date(now.getTime() - INGEST_RATE_WINDOW_MS);
      const dayStart = new Date(now.getTime() - 24 * 60 * 60 * 1_000);

      // Une seule requête plutôt que six allers-retours : le tableau de bord est
      // rafraîchi périodiquement par chaque poste connecté, et six requêtes par
      // poste et par minute finiraient par peser sur ce qu'elles mesurent.
      //
      // `server_time` et non `device_time` pour le débit : ce qui est mesuré ici,
      // c'est ce que le système **reçoit**, pas ce que les terminaux datent. Un
      // lot différé de trente points arrivés à l'instant compte comme trente
      // trames reçues maintenant — c'est bien la charge du moment.
      const rows = await db.$queryRaw<
        {
          sizeBytes: bigint;
          estimatedPositions: number;
          devicesTotal: bigint;
          devicesActive: bigint;
          devicesRevoked: bigint;
          positionsInWindow: bigint;
          lastPositionAt: Date | null;
          deadLetterTotal: bigint;
          deadLetterLast24h: bigint;
          deadLetterLastAt: Date | null;
        }[]
      >`
        SELECT
          pg_database_size(current_database())                        AS "sizeBytes",
          -- Estimation par les statistiques du planificateur : un comptage exact
          -- sur des millions de lignes coûterait plus cher que ce qu'il surveille.
          COALESCE((
            SELECT sum(child.reltuples)::bigint
            FROM pg_class parent
            JOIN pg_inherits ON pg_inherits.inhparent = parent.oid
            JOIN pg_class child ON child.oid = pg_inherits.inhrelid
            WHERE parent.relname = 'positions'
          ), 0)::double precision                                     AS "estimatedPositions",
          (SELECT count(*) FROM devices)                              AS "devicesTotal",
          (SELECT count(*) FROM devices
            WHERE last_seen_at IS NOT NULL
              AND last_seen_at >= ${silentBefore}::timestamptz)        AS "devicesActive",
          (SELECT count(*) FROM devices WHERE is_revoked)             AS "devicesRevoked",
          (SELECT count(*) FROM positions
            WHERE server_time >= ${windowStart}::timestamptz)          AS "positionsInWindow",
          (SELECT max(server_time) FROM positions
            WHERE server_time >= ${dayStart}::timestamptz)             AS "lastPositionAt",
          (SELECT count(*) FROM dead_letter)                          AS "deadLetterTotal",
          (SELECT count(*) FROM dead_letter
            WHERE created_at >= ${dayStart}::timestamptz)              AS "deadLetterLast24h",
          (SELECT max(created_at) FROM dead_letter)                   AS "deadLetterLastAt"`;

      const row = rows[0];
      if (row === undefined) throw new Error('relevé de santé vide');

      return {
        // Les `count(*)` sortent en `bigint`, que `JSON.stringify` refuse.
        sizeBytes: Number(row.sizeBytes),
        estimatedPositions: Math.max(0, Math.round(row.estimatedPositions)),
        devicesTotal: Number(row.devicesTotal),
        devicesActive: Number(row.devicesActive),
        devicesRevoked: Number(row.devicesRevoked),
        positionsInWindow: Number(row.positionsInWindow),
        lastPositionAt: row.lastPositionAt,
        deadLetterTotal: Number(row.deadLetterTotal),
        deadLetterLast24h: Number(row.deadLetterLast24h),
        deadLetterLastAt: row.deadLetterLastAt,
      };
    },
  };
}

/** Rapport rendu quand la base ne répond pas : tout à zéro, et le fait dit. */
function unreachable(at: Date): HealthReport {
  return {
    generatedAt: at.toISOString(),
    database: { reachable: false, sizeBytes: 0, estimatedPositions: 0 },
    devices: { total: 0, active: 0, silent: 0, revoked: 0 },
    ingestion: {
      positionsInWindow: 0,
      windowMs: INGEST_RATE_WINDOW_MS,
      positionsPerMinute: 0,
      lastPositionAt: null,
    },
    deadLetter: { total: 0, last24h: 0, lastAt: null },
  };
}

function toReport(snapshot: HealthSnapshot, at: Date): HealthReport {
  return {
    generatedAt: at.toISOString(),
    database: {
      reachable: true,
      sizeBytes: snapshot.sizeBytes,
      estimatedPositions: snapshot.estimatedPositions,
    },
    devices: {
      total: snapshot.devicesTotal,
      active: snapshot.devicesActive,
      // Déduit plutôt que compté à part : « silencieux » est exactement le
      // complément d'« actif », et deux requêtes séparées pourraient se
      // contredire si une trame arrive entre elles.
      silent: Math.max(0, snapshot.devicesTotal - snapshot.devicesActive),
      revoked: snapshot.devicesRevoked,
    },
    ingestion: {
      positionsInWindow: snapshot.positionsInWindow,
      windowMs: INGEST_RATE_WINDOW_MS,
      positionsPerMinute:
        Math.round((snapshot.positionsInWindow / (INGEST_RATE_WINDOW_MS / 60_000)) * 10) / 10,
      lastPositionAt: snapshot.lastPositionAt?.toISOString() ?? null,
    },
    deadLetter: {
      total: snapshot.deadLetterTotal,
      last24h: snapshot.deadLetterLast24h,
      lastAt: snapshot.deadLetterLastAt?.toISOString() ?? null,
    },
  };
}

export function createHealthRouter(deps: {
  authenticate: () => RequestHandler;
  repository: HealthRepository;
  now?: () => Date;
}): Router {
  const router = Router();
  const now = deps.now ?? ((): Date => new Date());

  router.get(
    '/health',
    deps.authenticate(),
    requirePermission('read', 'health'),
    handle(async (_req, res) => {
      const at = now();

      try {
        res.json(toReport(await deps.repository.snapshot(at), at));
      } catch (error) {
        logger.error(
          { errorType: error instanceof Error ? error.name : 'erreur inconnue' },
          'relevé de santé impossible',
        );

        res.json(unreachable(at));
      }
    }),
  );

  return router;
}
