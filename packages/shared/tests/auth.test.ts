// Schémas de la frontière d'authentification (TASKS.md 2.1).
//
// Un jeton signé reste une donnée entrante : la signature prouve l'origine,
// pas la forme. Ces tests portent surtout sur ce que les schémas **refusent**.

import { describe, expect, it } from 'vitest';

import {
  accessClaimsSchema,
  createChangePasswordSchema,
  loginSchema,
  refreshClaimsSchema,
} from '../src/auth';

const UUID = '4a5f1e2c-8b7d-4c3a-9e1f-2d3b4c5a6e7f';
const OTHER_UUID = '9f8e7d6c-5b4a-4392-8172-6f5e4d3c2b1a';

describe('loginSchema', () => {
  it('normalise le nom de connexion', () => {
    const parsed = loginSchema.parse({ username: '  Operateur.Niamey ', password: 'x'.repeat(12) });

    // Sans normalisation, `Admin` et `admin` porteraient deux compteurs de
    // verrouillage distincts pour un seul compte.
    expect(parsed.username).toBe('operateur.niamey');
  });

  it('refuse un champ en trop', () => {
    const result = loginSchema.safeParse({
      username: 'admin',
      password: 'x'.repeat(12),
      role: 'ADMIN',
    });

    expect(result.success).toBe(false);
  });

  it.each([
    ['nom vide', { username: '   ', password: 'x'.repeat(12) }],
    ['mot de passe vide', { username: 'admin', password: '' }],
    ['mot de passe démesuré', { username: 'admin', password: 'x'.repeat(1_000) }],
  ])('refuse %s', (_label, body) => {
    expect(loginSchema.safeParse(body).success).toBe(false);
  });

  // La politique de mot de passe ne s'applique pas à la connexion : un compte
  // ancien peut porter un secret hors politique, et le refuser à l'entrée
  // révélerait par la bande quels essais valent la peine.
  it('accepte à la connexion un mot de passe que la politique refuserait', () => {
    expect(loginSchema.safeParse({ username: 'admin', password: 'Password2024' }).success).toBe(
      true,
    );
  });
});

describe('createChangePasswordSchema', () => {
  it('applique la politique au nouveau mot de passe', () => {
    const result = createChangePasswordSchema('admin').safeParse({
      currentPassword: 'ancien-mot-de-passe',
      newPassword: 'court',
    });

    expect(result.success).toBe(false);
  });

  it('refuse de reconduire le mot de passe courant', () => {
    const result = createChangePasswordSchema('admin').safeParse({
      currentPassword: 'Zephyr-4291-Dune',
      newPassword: 'Zephyr-4291-Dune',
    });

    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['newPassword']);
  });

  it('accepte un changement conforme', () => {
    const result = createChangePasswordSchema('admin').safeParse({
      currentPassword: 'ancien-mot-de-passe',
      newPassword: 'Zephyr-4291-Dune',
    });

    expect(result.success).toBe(true);
  });
});

describe('accessClaimsSchema', () => {
  const claims = {
    sub: UUID,
    typ: 'access',
    username: 'operateur.niamey',
    role: 'OPERATEUR',
    unitId: OTHER_UUID,
    pwd: false,
  };

  it('accepte une charge utile complète', () => {
    expect(accessClaimsSchema.safeParse(claims).success).toBe(true);
  });

  it('tolère les revendications ajoutées par la bibliothèque', () => {
    const result = accessClaimsSchema.safeParse({
      ...claims,
      iss: 'sentinel',
      aud: 'sentinel-web',
    });
    expect(result.success).toBe(true);
  });

  // Le cas qui compte : un jeton de rafraîchissement, signé avec la même clé,
  // ne doit pas pouvoir servir de jeton d'accès.
  it("refuse un jeton d'un autre type", () => {
    expect(accessClaimsSchema.safeParse({ ...claims, typ: 'refresh' }).success).toBe(false);
  });

  it.each([
    ['un rôle inconnu', { role: 'SUPERADMIN' }],
    ["un sujet qui n'est pas un UUID", { sub: 'admin' }],
    ["une unité qui n'est pas un UUID", { unitId: '../../etc' }],
    ['un indicateur de mot de passe absent', { pwd: undefined }],
  ])('refuse %s', (_label, patch) => {
    expect(accessClaimsSchema.safeParse({ ...claims, ...patch }).success).toBe(false);
  });
});

describe('refreshClaimsSchema', () => {
  const claims = { sub: UUID, typ: 'refresh', jti: OTHER_UUID, fam: UUID };

  it('accepte une charge utile complète', () => {
    expect(refreshClaimsSchema.safeParse(claims).success).toBe(true);
  });

  it("refuse un jeton d'accès présenté au rafraîchissement", () => {
    expect(refreshClaimsSchema.safeParse({ ...claims, typ: 'access' }).success).toBe(false);
  });

  it("exige la famille et l'identifiant du jeton", () => {
    expect(refreshClaimsSchema.safeParse({ sub: UUID, typ: 'refresh' }).success).toBe(false);
  });
});
