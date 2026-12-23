// Accès base du job de rétention (TASKS.md 8.4).
//
// Trois écritures, trois raisons d'être en SQL brut ou dans une fonction SQL
// plutôt qu'en JavaScript :
//
//   - `purgePositions` appelle `partitions.purge_positions_before` (migration
//     `positions_purge_function`) : elle seule connaît le nom des partitions
//     et peut les déposer entières — le client Prisma ne voit que la table
//     logique `positions`, jamais ses partitions.
//   - `upsertDailyStats` calcule une distance géodésique (`ST_Length`) et une
//     ligne (`ST_MakeLine`) : des fonctions PostGIS que Prisma ne sait pas
//     exprimer, au même titre que `modules/positions/repository.ts`.
//   - `purgeExpiredRefreshTokens` est un `deleteMany` ordinaire ; rien ne
//     justifie du SQL brut ici.

import { getDb } from '@sentinel/db';
import { STOP_MAX_SPEED_KMH } from '@sentinel/shared';

export type PurgeResult = {
  droppedPartitions: number;
  deletedRows: number;
};

export type RetentionRepository = {
  /** Dépose les partitions entièrement antérieures à `cutoff`, purge le reste. */
  purgePositions(cutoff: Date): Promise<PurgeResult>;
  /** Jetons de rafraîchissement expirés — la famille révoquée reste lisible jusqu'à son expiration naturelle. */
  purgeExpiredRefreshTokens(now: Date): Promise<number>;
  /** (Re)calcule les agrégats quotidiens des véhicules dont une position tombe dans `[from, to)`. */
  upsertDailyStats(from: Date, to: Date): Promise<number>;
};

export function createRetentionRepository(): RetentionRepository {
  const db = getDb();

  return {
    async purgePositions(cutoff) {
      const rows = await db.$queryRaw<{ dropped_partitions: number; deleted_rows: bigint }[]>`
        SELECT * FROM "partitions"."purge_positions_before"(${cutoff})
      `;
      const row = rows[0];

      return {
        droppedPartitions: row?.dropped_partitions ?? 0,
        deletedRows: Number(row?.deleted_rows ?? 0n),
      };
    },

    async purgeExpiredRefreshTokens(now) {
      const result = await db.refreshToken.deleteMany({ where: { expiresAt: { lt: now } } });
      return result.count;
    },

    async upsertDailyStats(from, to) {
      /*
       * `moving_duration_s` : somme des intervalles entre deux positions
       * consécutives **du même véhicule et du même jour UTC** où la vitesse
       * atteint `STOP_MAX_SPEED_KMH` — le même seuil que la détection d'arrêt
       * de l'historique (`modules/positions/repository.ts`), pour qu'« en
       * mouvement » veuille dire la même chose aux deux endroits.
       *
       * `PARTITION BY vehicle_id, day` dans `LAG()` : l'intervalle entre le
       * dernier point d'un jour et le premier du suivant n'est jamais compté.
       * Un jour recalculé sous-estime donc légèrement son tout début — un
       * choix simple et honnête plutôt qu'un raccord entre jours qui
       * demanderait de porter le dernier point de la veille dans chaque
       * recalcul.
       *
       * `ON CONFLICT ... DO UPDATE` : le rappel de ce job (TASKS.md 8.4 —
       * plusieurs jours recalculés à chaque exécution, voir
       * `AGGREGATE_LOOKBACK_DAYS`) écrase la ligne de la veille avec des
       * positions arrivées en retard depuis, jusqu'à ce qu'elle sorte de la
       * fenêtre de rappel.
       */
      return db.$executeRaw`
        WITH points AS (
          SELECT
            p.vehicle_id,
            (date_trunc('day', p.device_time AT TIME ZONE 'UTC'))::date AS day,
            p.device_time,
            p.speed_kmh,
            p.geom::geometry AS geom
          FROM positions p
          WHERE p.vehicle_id IS NOT NULL
            AND p.device_time >= ${from}
            AND p.device_time < ${to}
        ),
        gaps AS (
          SELECT
            vehicle_id,
            day,
            device_time,
            speed_kmh,
            geom,
            EXTRACT(
              EPOCH FROM (device_time - LAG(device_time) OVER (PARTITION BY vehicle_id, day ORDER BY device_time))
            ) AS gap_s,
            (speed_kmh IS NOT NULL AND speed_kmh >= ${STOP_MAX_SPEED_KMH}) AS moving
          FROM points
        ),
        daily AS (
          SELECT
            vehicle_id,
            day,
            count(*) AS point_count,
            COALESCE(ST_Length(ST_MakeLine(geom ORDER BY device_time)::geography), 0) AS distance_m,
            COALESCE(sum(gap_s) FILTER (WHERE moving), 0) AS moving_duration_s,
            avg(speed_kmh) AS avg_speed_kmh,
            max(speed_kmh) AS max_speed_kmh
          FROM gaps
          GROUP BY vehicle_id, day
        )
        INSERT INTO "vehicle_daily_stats"
          ("vehicle_id", "date", "distance_m", "moving_duration_s", "avg_speed_kmh", "max_speed_kmh", "point_count", "computed_at")
        SELECT
          vehicle_id, day, distance_m, moving_duration_s::int, avg_speed_kmh, max_speed_kmh, point_count, now()
        FROM daily
        ON CONFLICT ("vehicle_id", "date") DO UPDATE SET
          "distance_m" = EXCLUDED."distance_m",
          "moving_duration_s" = EXCLUDED."moving_duration_s",
          "avg_speed_kmh" = EXCLUDED."avg_speed_kmh",
          "max_speed_kmh" = EXCLUDED."max_speed_kmh",
          "point_count" = EXCLUDED."point_count",
          "computed_at" = EXCLUDED."computed_at"
      `;
    },
  };
}
