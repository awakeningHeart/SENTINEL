// Balayage périodique des règles par absence (TASKS.md 5.2, ARCHITECTURE.md §1).
//
// Mince habillage autour de `createCronJob` (`jobs/cron-job.ts`), qui porte
// le câblage pg-boss commun à toutes les tâches planifiées de l'API — voir ce
// fichier pour le pourquoi de pg-boss plutôt qu'un `setInterval`.
//
// La granularité de cron est la minute : `* * * * *` est exactement la cadence
// demandée par la tâche. Rien de plus fin n'est possible, et rien de plus fin
// n'est utile — les seuils que ces règles surveillent se comptent en dizaines de
// minutes.
//
// **Le moteur reste indépendant de tout cela.** `AlertScheduler` ne connaît
// qu'une fonction à appeler ; le moteur, lui, ne connaît pas pg-boss. Ses tests
// appellent `tick()` directement, sans file ni base.

import { createCronJob } from './cron-job';
import type { CronJob } from './cron-job';

/** Nom de la file. Une constante : une faute de frappe créerait une file muette. */
export const ALERT_TICK_QUEUE = 'alerts-tick';

/** Toutes les minutes (TASKS.md 5.2 : « pg-boss 60 s »). */
export const ALERT_TICK_CRON = '* * * * *';

export type AlertScheduler = CronJob;

export type SchedulerOptions = {
  connectionString: string;
  /** Le balayage lui-même — `engine.tick`, en pratique. */
  onTick: () => Promise<void>;
  /**
   * Panne de la file ou d'un balayage. Sans ce point de sortie, une base
   * injoignable arrêterait la surveillance en silence, et la console vide
   * passerait pour une situation calme.
   */
  onError?: (error: Error) => void;
};

export function createAlertScheduler(options: SchedulerOptions): AlertScheduler {
  return createCronJob({
    connectionString: options.connectionString,
    queue: ALERT_TICK_QUEUE,
    cron: ALERT_TICK_CRON,
    applicationName: 'sentinel-api-jobs',
    onTick: options.onTick,
    onError: options.onError,
  });
}
