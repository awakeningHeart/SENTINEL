// Primitive commune à toutes les tâches planifiées de l'API : le balayage
// d'alertes (TASKS.md 5.2) et, depuis TASKS.md 8.4, la purge de rétention et
// les agrégats quotidiens.
//
// pg-boss, choisi pour la couche « jobs / files ». La
// question mérite d'être posée, puisqu'un `setInterval` ferait la même chose
// en trois lignes — et la réponse tient en deux points :
//
//   1. **La planification survit au processus.** L'échéance est en base, pas
//      dans la mémoire d'un serveur. Un redémarrage ne saute pas de tour.
//   2. **Une seule exécution à la fois.** Le verrou est tenu par la base :
//      deux instances de l'API — un redéploiement qui se recouvre, par
//      exemple — ne produisent pas deux purges simultanées de la même
//      partition.
//
// **La tâche reste indépendante de tout cela.** `createCronJob` ne connaît
// qu'une fonction à appeler (`onTick`) ; ce qu'elle fait — évaluer des règles,
// purger des positions — ne connaît pas pg-boss. C'est ce qui permet de
// tester chaque tâche sans file ni base (voir `jobs/rules.test.ts` et
// `jobs/retention.test.ts`), et de réserver les tests d'intégration
// (`*.db.test.ts`) au seul câblage.

import { PgBoss } from 'pg-boss';

export type CronJob = {
  start(): Promise<void>;
  stop(): Promise<void>;
};

export type CronJobOptions = {
  connectionString: string;
  /** Nom de la file pg-boss. Une faute de frappe créerait une file muette. */
  queue: string;
  /** Expression cron à laquelle la file est ordonnancée. */
  cron: string;
  /** Reconnaissable dans `pg_stat_activity`, au même titre que la connexion `LISTEN` du temps réel. */
  applicationName: string;
  /** Le travail lui-même. */
  onTick: () => Promise<void>;
  /**
   * Panne de la file ou d'une exécution. Sans ce point de sortie, une base
   * injoignable arrêterait la tâche en silence, et la console vide passerait
   * pour une situation calme.
   */
  onError?: (error: Error) => void;
};

export function createCronJob(options: CronJobOptions): CronJob {
  const report = (error: unknown): void => {
    options.onError?.(error instanceof Error ? error : new Error(String(error)));
  };

  let boss: PgBoss | null = null;

  return {
    async start(): Promise<void> {
      if (boss !== null) return;

      const instance = new PgBoss({
        connectionString: options.connectionString,
        application_name: options.applicationName,
        // Deux connexions suffisent : une file dont le seul travail est un
        // balayage périodique n'a pas besoin du pool par défaut, et chaque
        // connexion inutile est prise sur celles de PostgreSQL.
        max: 2,
      });

      // pg-boss émet `error` sur ses pannes internes ; sans écouteur, Node fait
      // tomber le processus — une file en difficulté ne doit pas emporter la
      // console de commandement.
      instance.on('error', report);

      await instance.start();

      // Obligatoire depuis pg-boss 10 : une file inexistante fait échouer
      // l'ordonnancement au lieu de la créer implicitement.
      await instance.createQueue(options.queue);

      await instance.work(options.queue, async () => {
        // L'erreur est signalée **et** relancée : signalée pour être
        // journalisée tout de suite, relancée pour que pg-boss marque le job
        // en échec plutôt que réussi. Une exécution qui échoue en silence
        // laisserait croire que la tâche tourne.
        try {
          await options.onTick();
        } catch (error) {
          report(error);
          throw error;
        }
      });

      // Idempotent : réordonnancer la même file remplace l'échéance au lieu
      // d'en ajouter une seconde. Un redémarrage ne multiplie donc pas les
      // exécutions.
      await instance.schedule(options.queue, options.cron);

      boss = instance;
    },

    async stop(): Promise<void> {
      const instance = boss;
      boss = null;
      if (instance === null) return;

      // `graceful` laisse une exécution en cours se terminer : l'interrompre
      // au milieu d'une purge de partition la laisserait à moitié faite.
      await instance.stop({ graceful: true });
    },
  };
}
