// Ordonnancement du job de rétention (TASKS.md 8.4).
//
// Mince habillage autour de `createCronJob`, au même titre que
// `jobs/scheduler.ts` pour le balayage d'alertes — voir ce dernier pour le
// pourquoi de pg-boss plutôt qu'un `setInterval`.
//
// **Une fois par nuit, pas plus souvent.** Contrairement au balayage
// d'alertes (une minute, TASKS.md 5.2), rien ici n'est urgent : une purge en
// retard de quelques heures ne met personne en danger, et l'exécuter à chaque
// minute ferait retraiter les mêmes jours pour rien. `02:00` UTC, en dehors
// des heures où un poste africain francophone est le plus probablement en
// veille active.

import { createCronJob } from './cron-job';
import type { CronJob } from './cron-job';

/** Nom de la file. Une constante : une faute de frappe créerait une file muette. */
export const RETENTION_QUEUE = 'retention-purge';

/** Une fois par nuit, à 02:00 UTC. */
export const RETENTION_CRON = '0 2 * * *';

export type RetentionScheduler = CronJob;

export type RetentionSchedulerOptions = {
  connectionString: string;
  /** Le travail lui-même — `RetentionJob.run`, en pratique. */
  onTick: () => Promise<void>;
  /**
   * Panne de la file ou d'une exécution. Sans ce point de sortie, une base
   * injoignable arrêterait la purge en silence, et un disque qui se remplit
   * de positions jamais purgées ne se remarquerait qu'au symptôme.
   */
  onError?: (error: Error) => void;
};

export function createRetentionScheduler(options: RetentionSchedulerOptions): RetentionScheduler {
  return createCronJob({
    connectionString: options.connectionString,
    queue: RETENTION_QUEUE,
    cron: RETENTION_CRON,
    applicationName: 'sentinel-api-jobs',
    onTick: options.onTick,
    onError: options.onError,
  });
}
