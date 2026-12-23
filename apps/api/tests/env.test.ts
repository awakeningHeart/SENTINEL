import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const DB = 'postgresql://sentinel:x@localhost:5432/sentinel?schema=public';
const SECRET = 'x'.repeat(48);

/**
 * `env.ts` valide au moment de l'import : chaque cas doit donc repartir d'un
 * cache de modules vide.
 */
async function loadEnv() {
  vi.resetModules();
  const module = await import('../src/env');
  return module.env;
}

/** Variables sans lesquelles rien ne démarre. Posées par défaut dans chaque cas. */
function stubRequired(): void {
  vi.stubEnv('DATABASE_URL', DB);
  vi.stubEnv('JWT_SECRET', SECRET);
}

describe("environnement de l'API", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('applique les ports et origines par défaut', async () => {
    stubRequired();
    vi.stubEnv('API_PORT', undefined);
    vi.stubEnv('WEB_ORIGIN', undefined);

    const env = await loadEnv();

    expect(env.API_PORT).toBe(4000);
    expect(env.WEB_ORIGIN).toBe('http://localhost:3000');
  });

  it('refuse de démarrer sans DATABASE_URL', async () => {
    vi.stubEnv('JWT_SECRET', SECRET);
    vi.stubEnv('DATABASE_URL', undefined);

    await expect(loadEnv()).rejects.toThrow(/DATABASE_URL/);
  });

  it("refuse une chaîne de connexion qui n'est pas PostgreSQL", async () => {
    stubRequired();
    vi.stubEnv('DATABASE_URL', 'mysql://sentinel@localhost/sentinel');

    await expect(loadEnv()).rejects.toThrow(/DATABASE_URL/);
  });

  // `localhost:3000` est une URL valide au sens de `new URL` : sans contrainte
  // de protocole, une origine CORS mal saisie serait acceptée.
  it('refuse une origine CORS sans protocole', async () => {
    stubRequired();
    vi.stubEnv('WEB_ORIGIN', 'localhost:3000');

    await expect(loadEnv()).rejects.toThrow(/WEB_ORIGIN/);
  });

  it('refuse un port hors plage', async () => {
    stubRequired();
    vi.stubEnv('API_PORT', '99999');

    await expect(loadEnv()).rejects.toThrow(/API_PORT/);
  });

  describe('secret de signature', () => {
    /**
     * Le point le plus sensible de tout le fichier. Une valeur par défaut
     * serait commode en développement et catastrophique ailleurs : un secret
     * de signature connu vaut un système sans authentification.
     */
    it('refuse de démarrer sans JWT_SECRET', async () => {
      vi.stubEnv('DATABASE_URL', DB);
      vi.stubEnv('JWT_SECRET', undefined);

      await expect(loadEnv()).rejects.toThrow(/JWT_SECRET/);
    });

    it('refuse un secret trop court pour avoir été tiré au sort', async () => {
      vi.stubEnv('DATABASE_URL', DB);
      vi.stubEnv('JWT_SECRET', 'sentinel');

      await expect(loadEnv()).rejects.toThrow(/JWT_SECRET/);
    });
  });

  describe('durées de vie des jetons', () => {
    it('applique les valeurs de SECURITY.md §1 par défaut', async () => {
      stubRequired();

      const env = await loadEnv();

      expect(env.AUTH_ACCESS_TTL_MINUTES).toBe(15);
      expect(env.AUTH_REFRESH_TTL_DAYS).toBe(7);
      expect(env.AUTH_LOCKOUT_THRESHOLD).toBe(5);
      expect(env.AUTH_LOCKOUT_MINUTES).toBe(15);
    });

    it('accepte une durée abaissée', async () => {
      stubRequired();
      vi.stubEnv('AUTH_ACCESS_TTL_MINUTES', '5');

      expect((await loadEnv()).AUTH_ACCESS_TTL_MINUTES).toBe(5);
    });

    // Ces durées sont des plafonds. Les allonger annulerait l'intérêt de la
    // rotation, et le plafond est posé ici plutôt que laissé à la discipline.
    it.each([
      ['AUTH_ACCESS_TTL_MINUTES', '60'],
      ['AUTH_REFRESH_TTL_DAYS', '30'],
    ])('refuse un %s au-delà du plafond', async (variable, value) => {
      stubRequired();
      vi.stubEnv(variable, value);

      await expect(loadEnv()).rejects.toThrow(new RegExp(variable));
    });
  });
});
