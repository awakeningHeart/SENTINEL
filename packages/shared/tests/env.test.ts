import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { EnvError, parseEnv } from '../src/env';

const schema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  SECRET: z.string().min(8),
  MODE: z.enum(['development', 'production']).default('development'),
});

describe('parseEnv', () => {
  it('accepte une configuration valide et coerce les types', () => {
    const env = parseEnv('test', schema, { PORT: '4321', SECRET: 'motdepasse-long' });

    expect(env.PORT).toBe(4321);
    expect(typeof env.PORT).toBe('number');
    expect(env.MODE).toBe('development');
  });

  it('applique les valeurs par défaut des variables absentes', () => {
    const env = parseEnv('test', schema, { SECRET: 'motdepasse-long' });

    expect(env.PORT).toBe(4000);
    expect(env.MODE).toBe('development');
  });

  it('ignore les variables non déclarées au schéma', () => {
    const env = parseEnv('test', schema, {
      SECRET: 'motdepasse-long',
      VARIABLE_ETRANGERE: 'ignorée',
    });

    expect(env).not.toHaveProperty('VARIABLE_ETRANGERE');
  });

  it('échoue quand une variable requise manque', () => {
    expect(() => parseEnv('test', schema, {})).toThrow(EnvError);
  });

  it('signale toutes les variables fautives, pas seulement la première', () => {
    try {
      parseEnv('test', schema, { PORT: '99999', SECRET: 'court' });
      expect.unreachable('parseEnv aurait dû lever');
    } catch (error) {
      expect(error).toBeInstanceOf(EnvError);
      expect((error as EnvError).variables).toEqual(['PORT', 'SECRET']);
    }
  });

  it("nomme l'application fautive", () => {
    expect(() => parseEnv('ingest', schema, {})).toThrow(/\[ingest\]/);
  });

  // SECURITY.md §5 — un message d'erreur finit dans un journal, et un journal
  // finit par être lu. C'est la garantie la plus importante de ce module.
  it('ne divulgue jamais la valeur des variables invalides', () => {
    const secretFuite = 'motdepasse-postgres-en-clair';

    try {
      parseEnv('api', schema, { PORT: 'pas-un-nombre', SECRET: secretFuite.slice(0, 3) });
      expect.unreachable('parseEnv aurait dû lever');
    } catch (error) {
      const message = (error as Error).message;

      expect(message).not.toContain(secretFuite.slice(0, 3));
      expect(message).not.toContain('pas-un-nombre');
      // Les noms, eux, doivent bien être présents : sans eux l'erreur est
      // inexploitable.
      expect(message).toContain('PORT');
      expect(message).toContain('SECRET');
    }
  });
});
