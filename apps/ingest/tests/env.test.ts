import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const DB = 'postgresql://sentinel:x@localhost:5432/sentinel?schema=public';

async function loadEnv() {
  vi.resetModules();
  const module = await import('../src/env');
  return module.env;
}

describe("environnement du service d'ingestion", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('écoute par défaut sur le port dédié aux terminaux', async () => {
    vi.stubEnv('DATABASE_URL', DB);
    vi.stubEnv('INGEST_PORT', undefined);

    const env = await loadEnv();

    expect(env.INGEST_PORT).toBe(4001);
  });

  it('plafonne par défaut à 60 positions par minute et par terminal', async () => {
    vi.stubEnv('DATABASE_URL', DB);
    vi.stubEnv('INGEST_RATE_LIMIT_PER_MIN', undefined);

    const env = await loadEnv();

    expect(env.INGEST_RATE_LIMIT_PER_MIN).toBe(60);
  });

  it('refuse un plafond nul ou négatif', async () => {
    vi.stubEnv('DATABASE_URL', DB);
    vi.stubEnv('INGEST_RATE_LIMIT_PER_MIN', '0');

    await expect(loadEnv()).rejects.toThrow(/INGEST_RATE_LIMIT_PER_MIN/);
  });

  it('refuse de démarrer sans DATABASE_URL', async () => {
    vi.stubEnv('DATABASE_URL', undefined);

    await expect(loadEnv()).rejects.toThrow(/DATABASE_URL/);
  });
});
