// L'ordonnanceur de la purge de rétention (TASKS.md 8.4).
//
// Même objet que `alert-scheduler.db.test.ts` — le câblage pg-boss, pas la
// cadence elle-même — désormais partagé par les deux via `createCronJob`
// (`jobs/cron-job.ts`). Voir ce fichier pour ce que ce test ne re-prouve pas.
//
// Prérequis : `pnpm db:up && pnpm db:deploy`.

import { disconnectDb } from '@sentinel/db';
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, expect, it } from 'vitest';

import {
  RETENTION_CRON,
  RETENTION_QUEUE,
  createRetentionScheduler,
} from '../src/jobs/retention-scheduler';

const connectionString = process.env['DATABASE_URL'] ?? '';

const ticks: number[] = [];

const scheduler = createRetentionScheduler({
  connectionString,
  onTick: () => {
    ticks.push(Date.now());
    return Promise.resolve();
  },
});

let observer: PgBoss;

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
  await observer.unschedule(RETENTION_QUEUE).catch(() => undefined);
  await observer.deleteAllJobs(RETENTION_QUEUE).catch(() => undefined);
  await observer.stop({ graceful: false });
  await scheduler.stop();
  await disconnectDb();
});

it('crée la file et l’échéance nocturne, exécute un travail déposé', async () => {
  expect(await observer.getQueue(RETENTION_QUEUE)).not.toBeNull();

  const schedules = await observer.getSchedules(RETENTION_QUEUE);
  expect(schedules).toHaveLength(1);
  expect(schedules[0]?.cron).toBe(RETENTION_CRON);
  expect(RETENTION_CRON).toBe('0 2 * * *');

  const before = ticks.length;
  await observer.send(RETENTION_QUEUE);
  await until(() => ticks.length > before);

  expect(ticks.length).toBe(before + 1);
});
