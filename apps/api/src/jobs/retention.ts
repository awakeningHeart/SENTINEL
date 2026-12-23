// Purge de rétention et agrégats quotidiens (TASKS.md 8.4, SECURITY.md §5).
//
// **Le job reste indépendant de pg-boss**, au même titre que le moteur
// d'alertes (`modules/alerts/engine.ts`) : il ne connaît qu'un dépôt à
// interroger, et se teste sans file ni horloge réelle
// (`tests/retention-job.test.ts`). `jobs/retention-scheduler.ts` est le seul
// point qui le branche sur une échéance pg-boss.
//
// **Les agrégats d'abord, la purge ensuite.** Les deux fenêtres ne se
// recouvrent pas dans les réglages par défaut (rappel de quelques jours contre
// rétention de 180), mais l'ordre reste le bon si l'un ou l'autre était un
// jour resserré : un agrégat calculé sur des positions déjà purgées
// compterait moins de points qu'il n'en existait réellement.

import { POSITION_MAX_AGE_MS } from '@sentinel/shared';

import type { RetentionRepository } from '../modules/retention/repository';

const DAY_MS = 24 * 60 * 60 * 1_000;

/**
 * Fenêtre de recalcul par défaut : la tolérance d'âge de l'ingestion
 * (48 h, `POSITION_MAX_AGE_MS`) arrondie au jour, plus un jour de marge —
 * trois jours en pratique. Dérivée plutôt qu'un « 3 » posé là : le jour où
 * `POSITION_MAX_AGE_MS` change, cette fenêtre suit sans qu'on ait à s'en
 * souvenir.
 */
export const DEFAULT_AGGREGATE_LOOKBACK_DAYS = Math.ceil(POSITION_MAX_AGE_MS / DAY_MS) + 1;

export type RetentionJobOptions = {
  repository: RetentionRepository;
  /** SECURITY.md §5 : 180 jours par défaut, configurable (`POSITION_RETENTION_DAYS`). */
  retentionDays: number;
  /**
   * Fenêtre de recalcul des agrégats, en jours en arrière depuis maintenant.
   *
   * Pas seulement « hier » : l'ingestion accepte des trames vieilles de 48 h
   * (scénario `rafale-differee`), et un agrégat calculé la nuit
   * suivant un jour manquerait les positions rattrapées après coup. Recalculer
   * plusieurs jours à chaque exécution est peu coûteux — une poignée de jours
   * de positions, pas 180 — et l'écriture est un upsert : rejouer un jour déjà
   * à jour ne fait que réécrire la même ligne.
   */
  aggregateLookbackDays: number;
  now?: () => Date;
};

export type RetentionResult = {
  droppedPartitions: number;
  deletedPositions: number;
  deletedRefreshTokens: number;
  /** Lignes (véhicule × jour) écrites ou réécrites dans `vehicle_daily_stats`. */
  aggregatedDays: number;
};

export type RetentionJob = {
  run(): Promise<RetentionResult>;
};

export function createRetentionJob(options: RetentionJobOptions): RetentionJob {
  const now = options.now ?? ((): Date => new Date());

  return {
    async run(): Promise<RetentionResult> {
      const at = now();
      const cutoff = new Date(at.getTime() - options.retentionDays * DAY_MS);
      const aggregateFrom = new Date(at.getTime() - options.aggregateLookbackDays * DAY_MS);

      const aggregatedDays = await options.repository.upsertDailyStats(aggregateFrom, at);
      const { droppedPartitions, deletedRows: deletedPositions } =
        await options.repository.purgePositions(cutoff);
      const deletedRefreshTokens = await options.repository.purgeExpiredRefreshTokens(at);

      return { droppedPartitions, deletedPositions, deletedRefreshTokens, aggregatedDays };
    },
  };
}
