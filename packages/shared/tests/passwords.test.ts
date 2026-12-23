// Politique de mot de passe (SECURITY.md §1).
//
// L'enjeu de ces tests n'est pas la longueur minimale — elle se vérifie d'un
// coup d'œil — mais la **réduction** : c'est elle qui décide si la liste de
// mots de passe courants sert à quelque chose. Une liste consultée sans
// réduction n'écarte rien, puisque le minimum de douze caractères exclut déjà
// tous les mots de passe courts et que l'utilisateur y répond en ajoutant
// l'année en cours.

import { describe, expect, it } from 'vitest';

import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_DISTINCT_CHARS,
  PASSWORD_MIN_LENGTH,
  checkPassword,
  createNewPasswordSchema,
  reductions,
} from '../src/passwords';

describe('reductions', () => {
  // La variante littérale retire les chiffres, la variante substituée les
  // interprète : c'est ce qui permet de reconnaître à la fois `Password2024`
  // et `P@ssw0rd`, dont le `0` ne joue pas le même rôle.
  it.each([
    ['Password2024', 'pasword'],
    ['P@ssw0rd-123', 'pasword'],
    ['Passsssword', 'pasword'],
    ['az3rty-UIOP', 'azertyuiop'],
    ['M0tDeP4sse!!', 'motdepase'],
  ])('reconnaît la racine de %s', (input, root) => {
    expect(reductions(input)).toContain(root);
  });

  it('ramène un motif répété à ce motif', () => {
    expect(reductions('azertyazerty')).toContain('azerty');
  });

  it('ne renvoie que des lettres minuscules', () => {
    for (const form of reductions('Aa1!  -_ Bb')) {
      expect(form).toMatch(/^[a-z]*$/);
    }
  });

  it("ne produit qu'une forme quand les deux coïncident", () => {
    expect(reductions('chameau')).toEqual(['chameau']);
  });
});

describe('longueur', () => {
  it('refuse en dessous du minimum', () => {
    expect(checkPassword('a'.repeat(PASSWORD_MIN_LENGTH - 1))).toEqual({ reason: 'TOO_SHORT' });
  });

  // Sans plafond, la route de connexion offrirait à un anonyme le droit de
  // faire hacher un mégaoctet en argon2id à chaque requête.
  it('refuse au-delà du plafond', () => {
    const long = `Correct-Cheval-${'x'.repeat(PASSWORD_MAX_LENGTH)}`;
    expect(checkPassword(long)).toEqual({ reason: 'TOO_LONG' });
  });

  it('accepte un mot de passe long et varié', () => {
    expect(checkPassword('Vent-du-Sahel-2026')).toBeNull();
  });
});

describe('répétition', () => {
  it.each(['abababababab', 'aaaaaaaaaaaaaaaa', 'xyzxyzxyzxyz'])(
    'refuse %s, qui atteint la longueur sans rien apporter',
    (password) => {
      expect(password.length).toBeGreaterThanOrEqual(PASSWORD_MIN_LENGTH);
      expect(checkPassword(password)).toEqual({ reason: 'TOO_FEW_DISTINCT' });
    },
  );

  // Six caractères distincts : le compte y est. C'est la répétition du motif,
  // reconnue par la réduction, qui le fait tomber dans la liste des courants.
  it('refuse azertyazerty, une marche de clavier répétée', () => {
    expect(new Set('azertyazerty').size).toBe(PASSWORD_MIN_DISTINCT_CHARS);
    expect(checkPassword('azertyazerty')).toEqual({ reason: 'COMMON' });
  });

  it('accepte tout juste le nombre de caractères distincts exigé', () => {
    const password = 'abcdef'.repeat(2);
    expect(new Set(password).size).toBe(PASSWORD_MIN_DISTINCT_CHARS);
    expect(checkPassword(password)).toBeNull();
  });
});

describe('mots de passe courants', () => {
  // Chacun de ces exemples fait douze caractères ou plus : sans réduction, ils
  // passeraient tous.
  it.each([
    'Password2024',
    'P@ssw0rd-123',
    'MotDePasse01',
    'AzertyUiop12',
    'Sentinel2026',
    'Administrateur',
    'Gendarmerie1',
  ])('refuse %s', (password) => {
    expect(password.length).toBeGreaterThanOrEqual(PASSWORD_MIN_LENGTH);
    expect(checkPassword(password)).toEqual({ reason: 'COMMON' });
  });

  it("accepte une phrase de passe qui n'y ressemble pas", () => {
    expect(checkPassword('trois-chameaux-bleus')).toBeNull();
  });
});

describe('nom de connexion', () => {
  it('refuse un mot de passe qui contient le nom du compte', () => {
    expect(checkPassword('operateur.niamey-2026', 'operateur.niamey')).toEqual({
      reason: 'CONTAINS_USERNAME',
    });
  });

  // La réduction s'applique des deux côtés : la substitution de caractères ne
  // suffit pas à masquer l'identifiant.
  it('voit à travers les substitutions de caractères', () => {
    expect(checkPassword('C0mm4nd4nt-Zephyr', 'commandant')).toEqual({
      reason: 'CONTAINS_USERNAME',
    });
  });

  it('ignore un nom de connexion trop court pour être significatif', () => {
    expect(checkPassword('abc-Zephyr-4291', 'abc')).toBeNull();
  });

  it('accepte un mot de passe sans rapport avec le compte', () => {
    expect(checkPassword('Zephyr-4291-Dune', 'operateur.niamey')).toBeNull();
  });
});

describe('schéma Zod', () => {
  it('rend le motif du refus, pas un message générique', () => {
    const result = createNewPasswordSchema('admin').safeParse('Password2024');

    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toMatch(/trop courant/);
  });

  it('accepte un mot de passe conforme', () => {
    expect(createNewPasswordSchema('admin').safeParse('Zephyr-4291-Dune').success).toBe(true);
  });
});
