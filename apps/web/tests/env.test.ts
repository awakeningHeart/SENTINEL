import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

async function loadEnv() {
  vi.resetModules();
  const module = await import('../lib/env');
  return module.env;
}

describe('environnement du frontend', () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('pointe par défaut sur les services locaux', async () => {
    const env = await loadEnv();

    expect(env.NEXT_PUBLIC_API_URL).toBe('http://localhost:4000');
    expect(env.NEXT_PUBLIC_SOCKET_URL).toBe('http://localhost:4000');
  });

  it('accepte une surcharge explicite', async () => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://pc.interne:4000');

    const env = await loadEnv();

    expect(env.NEXT_PUBLIC_API_URL).toBe('https://pc.interne:4000');
  });

  it('refuse une URL malformée', async () => {
    vi.stubEnv('NEXT_PUBLIC_SOCKET_URL', 'localhost:4000');

    await expect(loadEnv()).rejects.toThrow(/NEXT_PUBLIC_SOCKET_URL/);
  });
});
