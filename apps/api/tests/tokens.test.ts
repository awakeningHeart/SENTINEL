// Signature et vérification des jetons (TASKS.md 2.1).
//
// Ce que ces tests cherchent : les jetons qu'il ne faut **pas** accepter.
// Une signature valide ne suffit pas — un jeton de rafraîchissement porte la
// même, et un jeton expiré aussi.

import type { SessionUser } from '@sentinel/shared';
import { describe, expect, it } from 'vitest';

import { createTokenService } from '../src/modules/auth/tokens';

const SECRET = 'secret-de-test-suffisamment-long-pour-hs256';

const USER: SessionUser = {
  id: '4a5f1e2c-8b7d-4c3a-9e1f-2d3b4c5a6e7f',
  username: 'operateur.niamey',
  fullName: 'Opérateur Niamey',
  role: 'OPERATEUR',
  unitId: '9f8e7d6c-5b4a-4392-8172-6f5e4d3c2b1a',
  mustChangePassword: false,
};

function build(options: { secret?: string; now?: () => Date } = {}) {
  return createTokenService({
    secret: options.secret ?? SECRET,
    accessTtlMinutes: 15,
    refreshTtlDays: 7,
    ...(options.now === undefined ? {} : { now: options.now }),
  });
}

describe("jeton d'accès", () => {
  it('transporte identité, rôle et unité', async () => {
    const tokens = build();

    const { token } = await tokens.signAccess(USER);
    const verified = await tokens.verifyAccess(token);

    expect(verified.ok).toBe(true);
    expect(verified.ok && verified.claims).toMatchObject({
      sub: USER.id,
      username: USER.username,
      role: 'OPERATEUR',
      unitId: USER.unitId,
      pwd: false,
      typ: 'access',
    });
  });

  /**
   * La portée n'est **pas** dans le jeton : elle se recalcule à chaque requête.
   * Un jeton qui la transporterait serait une autorisation figée pour quinze
   * minutes, que l'on ne pourrait plus restreindre après une réorganisation.
   */
  it('ne transporte pas la portée par unité', async () => {
    const tokens = build();

    const { token } = await tokens.signAccess(USER);
    const verified = await tokens.verifyAccess(token);

    expect(verified.ok && verified.claims).not.toHaveProperty('unitIds');
    expect(verified.ok && verified.claims).not.toHaveProperty('scope');
  });

  it('expire au bout de la durée annoncée', async () => {
    let clock = new Date('2026-08-12T10:00:00.000Z');
    const tokens = build({ now: () => clock });

    const { token, expiresAt } = await tokens.signAccess(USER);
    expect(expiresAt.toISOString()).toBe('2026-08-12T10:15:00.000Z');

    clock = new Date('2026-08-12T10:14:59.000Z');
    expect((await tokens.verifyAccess(token)).ok).toBe(true);

    clock = new Date('2026-08-12T10:15:01.000Z');
    const expired = await tokens.verifyAccess(token);

    // Le motif est distingué : le client rafraîchit en silence sur `EXPIRED`,
    // il retourne à l'écran de connexion sur `INVALID`.
    expect(expired).toEqual({ ok: false, reason: 'EXPIRED' });
  });

  it('refuse un jeton signé avec un autre secret', async () => {
    const attacker = build({ secret: 'un-autre-secret-tout-aussi-long-mais-faux' });
    const { token } = await attacker.signAccess(USER);

    expect(await build().verifyAccess(token)).toEqual({ ok: false, reason: 'INVALID' });
  });

  it.each([
    ['vide', ''],
    ['tronqué', 'eyJhbGciOiJIUzI1NiJ9.abc'],
    ["qui n'est pas un JWT", 'bonjour'],
  ])('refuse un jeton %s', async (_label, token) => {
    expect(await build().verifyAccess(token)).toEqual({ ok: false, reason: 'INVALID' });
  });

  /**
   * Confusion d'algorithme : l'attaque classique sur les JWT. `alg: none`
   * donne un jeton sans signature que les implémentations naïves acceptent.
   * `jose` reçoit ici une liste d'algorithmes autorisés, et l'en-tête du jeton
   * n'a pas voix au chapitre.
   */
  it('refuse un jeton non signé (alg: none)', async () => {
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(
      JSON.stringify({
        sub: USER.id,
        typ: 'access',
        username: 'admin',
        role: 'ADMIN',
        unitId: USER.unitId,
        pwd: false,
        iss: 'sentinel',
        aud: 'sentinel-console',
        exp: Math.floor(Date.now() / 1_000) + 3_600,
      }),
    ).toString('base64url');

    expect(await build().verifyAccess(`${header}.${payload}.`)).toEqual({
      ok: false,
      reason: 'INVALID',
    });
  });
});

describe('jeton de rafraîchissement', () => {
  it('transporte la famille et son propre identifiant', async () => {
    const tokens = build();

    const { token } = await tokens.signRefresh({
      userId: USER.id,
      jti: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa',
      familyId: 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb',
    });

    const verified = await tokens.verifyRefresh(token);

    expect(verified.ok && verified.claims).toMatchObject({
      sub: USER.id,
      typ: 'refresh',
      jti: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa',
      fam: 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb',
    });
  });

  it('vit sept jours', async () => {
    const clock = new Date('2026-08-12T10:00:00.000Z');
    const tokens = build({ now: () => clock });

    const { expiresAt } = await tokens.signRefresh({
      userId: USER.id,
      jti: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa',
      familyId: 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb',
    });

    expect(expiresAt.toISOString()).toBe('2026-08-19T10:00:00.000Z');
  });
});

/**
 * Les deux jetons portent la même signature : seul `typ` les distingue. Sans
 * cette vérification, un jeton de rafraîchissement — qui vit sept jours et
 * traîne dans un cookie — servirait de jeton d'accès.
 */
describe('étanchéité entre les deux types', () => {
  it("refuse un jeton de rafraîchissement présenté comme jeton d'accès", async () => {
    const tokens = build();

    const { token } = await tokens.signRefresh({
      userId: USER.id,
      jti: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa',
      familyId: 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb',
    });

    expect(await tokens.verifyAccess(token)).toEqual({ ok: false, reason: 'INVALID' });
  });

  it("refuse un jeton d'accès présenté au rafraîchissement", async () => {
    const tokens = build();

    const { token } = await tokens.signAccess(USER);

    expect(await tokens.verifyRefresh(token)).toEqual({ ok: false, reason: 'INVALID' });
  });
});
