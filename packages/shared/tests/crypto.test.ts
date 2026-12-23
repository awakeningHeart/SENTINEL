import { describe, expect, it } from 'vitest';

import {
  ARGON2_OPTIONS,
  DEVICE_KEY_PREFIX_LENGTH,
  generateDeviceKey,
  hashSecret,
  verifySecret,
} from '../src/crypto';

/**
 * Les paramètres de SECURITY.md §1 ne sont pas indicatifs : un `memoryCost`
 * baissé « pour accélérer les tests » finit toujours en production, et rien ne
 * le signale — le hachage continue de fonctionner, simplement plus vite à
 * casser.
 */
describe('paramètres argon2id', () => {
  it('respecte les minimums de SECURITY.md §1', () => {
    expect(ARGON2_OPTIONS.memoryCost).toBeGreaterThanOrEqual(19_456);
    expect(ARGON2_OPTIONS.timeCost).toBeGreaterThanOrEqual(2);
    expect(ARGON2_OPTIONS.parallelism).toBe(1);
  });

  it('emploie argon2id, ni argon2d ni argon2i', async () => {
    // 2 = `Algorithm.Argon2id`. L'empreinte porte l'algorithme en clair : on la
    // vérifie sur le résultat, pas seulement sur l'intention.
    expect(ARGON2_OPTIONS.algorithm).toBe(2);
    expect(await hashSecret('vérification-de-l-algorithme')).toMatch(
      /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/,
    );
  });
});

describe('hachage des secrets', () => {
  it('reconnaît le secret et rejette tout le reste', async () => {
    const digest = await hashSecret('mot-de-passe-de-démonstration');

    expect(await verifySecret(digest, 'mot-de-passe-de-démonstration')).toBe(true);
    expect(await verifySecret(digest, 'mot-de-passe-de-demonstration')).toBe(false);
    expect(await verifySecret(digest, '')).toBe(false);
  });

  /** Le sel fait partie de l'empreinte : deux comptes au même mot de passe ne se repèrent pas. */
  it('ne produit jamais deux fois la même empreinte', async () => {
    const [first, second] = await Promise.all([hashSecret('identique'), hashSecret('identique')]);

    expect(first).not.toBe(second);
    expect(await verifySecret(second, 'identique')).toBe(true);
  });

  /**
   * Une ligne corrompue en base doit se traduire par un refus, pas par une
   * erreur 500 : la différence de comportement signalerait à l'attaquant que ce
   * compte-là est particulier.
   */
  it('refuse une empreinte illisible sans lever d’exception', async () => {
    await expect(verifySecret('pas-une-empreinte', 'peu importe')).resolves.toBe(false);
    await expect(verifySecret('', 'peu importe')).resolves.toBe(false);
  });
});

describe('clés de terminal', () => {
  /** SECURITY.md §2 : jeton aléatoire d'au moins 256 bits. */
  it('tire au moins 256 bits d’entropie', () => {
    const { key } = generateDeviceKey();

    // base64url : 4 caractères pour 3 octets, sans remplissage.
    expect(Buffer.from(key, 'base64url')).toHaveLength(32);
  });

  it('conserve un préfixe de 8 caractères, extrait de la clé', () => {
    const { key, prefix } = generateDeviceKey();

    expect(prefix).toHaveLength(DEVICE_KEY_PREFIX_LENGTH);
    expect(key.startsWith(prefix)).toBe(true);
  });

  /** Une clé prévisible vaudrait absence de clé. */
  it('ne répète pas ses tirages', () => {
    const keys = new Set(Array.from({ length: 50 }, () => generateDeviceKey().key));

    expect(keys.size).toBe(50);
  });

  it("n'emploie aucun caractère à échapper dans un en-tête HTTP", () => {
    for (let i = 0; i < 20; i += 1) {
      expect(generateDeviceKey().key).toMatch(/^[A-Za-z0-9_-]+$/);
    }
  });
});
