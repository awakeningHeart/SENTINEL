// L'ordonnanceur du balayage périodique (TASKS.md 5.2).
//
// Ce qui est vérifié n'est pas que soixante secondes s'écoulent — attendre une
// minute par cas ferait une suite que personne ne lancerait — mais que le
// **câblage** est bon : la file existe, l'échéance est enregistrée en base à la
// bonne cadence, un travail déposé à la main est bien exécuté par notre
// gestionnaire, et l'arrêt ne laisse rien derrière lui.
//
// C'est précisément ce qu'un `setInterval` ne permettrait pas de vérifier, et
// aussi la raison de préférer pg-boss : l'échéance est une ligne de table, donc
// observable.
//
// Prérequis : `pnpm db:up && pnpm db:deploy`. pg-boss crée son propre schéma
// (`pgboss`) au premier démarrage ; aucune migration Prisma ne le décrit, et
// c'est voulu — la file appartient à pg-boss, pas à notre modèle de données.

import { disconnectDb } from '@sentinel/db';
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ALERT_TICK_CRON, ALERT_TICK_QUEUE, createAlertScheduler } from '../src/jobs/scheduler';

const connectionString = process.env['DATABASE_URL'] ?? '';

/** Balayages déclenchés par la file. */
const ticks: number[] = [];
const failures: Error[] = [];

let shouldFail = false;

const scheduler = createAlertScheduler({
  connectionString,
  onTick: () => {
    ticks.push(Date.now());

    return shouldFail ? Promise.reject(new Error('balayage en échec')) : Promise.resolve();
  },
  onError: (error) => failures.push(error),
});

/** Client d'observation : il regarde la file sans y travailler. */
let observer: PgBoss;

/** Attend qu'une condition devienne vraie, ou échoue. */
async function until(condition: () => boolean, timeoutMs = 8_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (!condition()) {
    if (Date.now() > deadline) throw new Error('condition jamais satisfaite');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

beforeAll(async () => {
  if (connectionString === '') throw new Error('DATABASE_URL absente');

  await scheduler.start();

  observer = new PgBoss({ connectionString, application_name: 'sentinel-test-observer', max: 1 });
  observer.on('error', () => undefined);
  await observer.start();
});

afterAll(async () => {
  // L'échéance est retirée : la laisser ferait tourner un balayage toutes les
  // minutes dans la base de développement, longtemps après la fin des tests.
  await observer.unschedule(ALERT_TICK_QUEUE).catch(() => undefined);
  await observer.deleteAllJobs(ALERT_TICK_QUEUE).catch(() => undefined);
  await observer.stop({ graceful: false });
  await scheduler.stop();
  await disconnectDb();
});

describe('câblage de la file', () => {
  it('crée la file du balayage', async () => {
    expect(await observer.getQueue(ALERT_TICK_QUEUE)).not.toBeNull();
  });

  /** La cadence demandée par la tâche : une minute, la granularité la plus fine de cron. */
  it("enregistre l'échéance à la minute", async () => {
    const schedules = await observer.getSchedules(ALERT_TICK_QUEUE);

    expect(schedules).toHaveLength(1);
    expect(schedules[0]?.cron).toBe(ALERT_TICK_CRON);
    expect(ALERT_TICK_CRON).toBe('* * * * *');
  });

  /**
   * Un redémarrage ne doit pas multiplier les balayages : réordonnancer la même
   * file remplace l'échéance au lieu d'en ajouter une seconde.
   */
  it("ne double pas l'échéance quand l'ordonnanceur redémarre", async () => {
    await scheduler.stop();
    await scheduler.start();

    expect(await observer.getSchedules(ALERT_TICK_QUEUE)).toHaveLength(1);
  });
});

describe('exécution', () => {
  it('exécute un balayage déposé dans la file', async () => {
    const before = ticks.length;

    await observer.send(ALERT_TICK_QUEUE);
    await until(() => ticks.length > before);

    expect(ticks.length).toBe(before + 1);
  });

  /**
   * Un balayage qui échoue doit être signalé **et** marqué en échec : le taire
   * laisserait croire que la surveillance tourne, et une console vide passerait
   * pour une situation calme.
   */
  it('signale un balayage en échec', async () => {
    const before = failures.length;
    shouldFail = true;

    await observer.send(ALERT_TICK_QUEUE);
    await until(() => failures.length > before);

    shouldFail = false;

    expect(failures.at(-1)?.message).toBe('balayage en échec');
  });
});
