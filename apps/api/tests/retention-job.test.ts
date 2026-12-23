// Le job de rétention (TASKS.md 8.4), sans base ni file : un dépôt simulé
// suffit à en vérifier l'orchestration — quelles fenêtres sont calculées,
// dans quel ordre les trois écritures ont lieu, ce que `run()` rend. Le
// comportement du dépôt lui-même (purge par partitions, agrégat géodésique)
// se prouve contre une vraie base dans `retention.db.test.ts`.

import { describe, expect, it, vi } from 'vitest';

import { createRetentionJob } from '../src/jobs/retention';
import type { RetentionRepository } from '../src/modules/retention/repository';

const NOW = new Date('2026-09-01T02:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1_000;

function repository(overrides: Partial<RetentionRepository> = {}): RetentionRepository {
  return {
    purgePositions: vi.fn().mockResolvedValue({ droppedPartitions: 0, deletedRows: 0 }),
    purgeExpiredRefreshTokens: vi.fn().mockResolvedValue(0),
    upsertDailyStats: vi.fn().mockResolvedValue(0),
    ...overrides,
  };
}

describe('fenêtres calculées', () => {
  it('purge tout ce qui précède `retentionDays` jours avant maintenant', async () => {
    const purgePositions = vi.fn().mockResolvedValue({ droppedPartitions: 0, deletedRows: 0 });
    const job = createRetentionJob({
      repository: repository({ purgePositions }),
      retentionDays: 180,
      aggregateLookbackDays: 3,
      now: () => NOW,
    });

    await job.run();

    expect(purgePositions).toHaveBeenCalledWith(new Date(NOW.getTime() - 180 * DAY_MS));
  });

  it('recalcule les agrégats sur la fenêtre de rappel, jusqu’à maintenant', async () => {
    const upsertDailyStats = vi.fn().mockResolvedValue(0);
    const job = createRetentionJob({
      repository: repository({ upsertDailyStats }),
      retentionDays: 180,
      aggregateLookbackDays: 3,
      now: () => NOW,
    });

    await job.run();

    expect(upsertDailyStats).toHaveBeenCalledWith(new Date(NOW.getTime() - 3 * DAY_MS), NOW);
  });

  /** Les jetons expirés sortent au même instant que la purge, sans fenêtre propre. */
  it('purge les jetons de rafraîchissement expirés à `now`', async () => {
    const purgeExpiredRefreshTokens = vi.fn().mockResolvedValue(0);
    const job = createRetentionJob({
      repository: repository({ purgeExpiredRefreshTokens }),
      retentionDays: 180,
      aggregateLookbackDays: 3,
      now: () => NOW,
    });

    await job.run();

    expect(purgeExpiredRefreshTokens).toHaveBeenCalledWith(NOW);
  });
});

describe('ordre des écritures', () => {
  /**
   * Un agrégat calculé sur des positions déjà purgées compterait moins de
   * points qu'il n'en existait réellement — même si les fenêtres par défaut
   * ne se recouvrent jamais (rappel de quelques jours contre rétention de
   * 180), l'ordre reste celui qui resterait correct si elles se resserraient.
   */
  it('calcule les agrégats avant de purger les positions', async () => {
    const order: string[] = [];
    const job = createRetentionJob({
      repository: repository({
        upsertDailyStats: vi.fn().mockImplementation(() => {
          order.push('agrégats');
          return Promise.resolve(0);
        }),
        purgePositions: vi.fn().mockImplementation(() => {
          order.push('purge');
          return Promise.resolve({ droppedPartitions: 0, deletedRows: 0 });
        }),
      }),
      retentionDays: 180,
      aggregateLookbackDays: 3,
      now: () => NOW,
    });

    await job.run();

    expect(order).toEqual(['agrégats', 'purge']);
  });
});

describe('résultat', () => {
  it('rend les comptes des trois écritures', async () => {
    const job = createRetentionJob({
      repository: repository({
        upsertDailyStats: vi.fn().mockResolvedValue(11),
        purgePositions: vi.fn().mockResolvedValue({ droppedPartitions: 2, deletedRows: 4_200 }),
        purgeExpiredRefreshTokens: vi.fn().mockResolvedValue(7),
      }),
      retentionDays: 180,
      aggregateLookbackDays: 3,
      now: () => NOW,
    });

    await expect(job.run()).resolves.toEqual({
      droppedPartitions: 2,
      deletedPositions: 4_200,
      deletedRefreshTokens: 7,
      aggregatedDays: 11,
    });
  });
});
