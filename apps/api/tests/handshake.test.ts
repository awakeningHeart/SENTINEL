// Authentification du handshake Socket.IO (TASKS.md 4.1).
//
// Les mêmes refus que côté REST, sur l'autre transport : c'est la propriété à
// tenir. Un jeton refusé par `authenticate` et accepté par le handshake
// ouvrirait un flux permanent là où une requête ponctuelle est bloquée.
//
// Le refus lui-même se vérifie ici sur la fonction, et de bout en bout sur de
// vrais sockets dans `realtime-server.test.ts` : les deux sont nécessaires,
// puisque c'est Socket.IO qui décide de ce qui parvient au client.

import type { Role } from '@sentinel/shared';
import { describe, expect, it } from 'vitest';

import { createHandshakeAuthenticator } from '../src/realtime/handshake';
import { createTokenService } from '../src/modules/auth/tokens';
import { createUnitScopeResolver } from '../src/modules/scope/visible-units';
import { CMD, NIA, TIL, UNIT_TREE } from './helpers/units';

const SECRET = 'secret-de-test-suffisamment-long-pour-hs256';
const NOW = new Date('2026-08-12T10:00:00.000Z');

function build(options: { accessTtlMinutes?: number; now?: Date } = {}) {
  const clock = options.now ?? NOW;

  const tokens = createTokenService({
    secret: SECRET,
    accessTtlMinutes: options.accessTtlMinutes ?? 15,
    refreshTtlDays: 7,
    now: () => clock,
  });

  const scopeResolver = createUnitScopeResolver({
    descendantUnitIds: (rootId) => Promise.resolve(UNIT_TREE[rootId] ?? []),
    ttlMs: 0,
  });

  const authenticate = createHandshakeAuthenticator({
    tokens,
    scopeResolver,
    now: () => clock,
  });

  const tokenFor = async (
    role: Role,
    unitId: string,
    mustChangePassword = false,
  ): Promise<string> =>
    (
      await tokens.signAccess({
        id: '99999999-0003-4000-8000-000000000003',
        username: role.toLowerCase(),
        fullName: role.toLowerCase(),
        role,
        unitId,
        mustChangePassword,
      })
    ).token;

  return { authenticate, tokens, tokenFor };
}

/** Code de refus porté par l'erreur, ou `undefined` si l'appel a réussi. */
async function refusalOf(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return (error as { data?: { code?: string } }).data?.code;
  }
}

describe('handshake — refus', () => {
  it('refuse un handshake sans jeton', async () => {
    const { authenticate } = build();

    expect(await refusalOf(authenticate({}))).toBe('UNAUTHENTICATED');
    expect(await refusalOf(authenticate(undefined))).toBe('UNAUTHENTICATED');
  });

  it('refuse un jeton mal formé', async () => {
    const { authenticate } = build();

    expect(await refusalOf(authenticate({ token: 'pas.un.jeton' }))).toBe('UNAUTHENTICATED');
  });

  /**
   * Un jeton de rafraîchissement porte notre signature : seule la revendication
   * `typ` l'empêche de servir ici. Le vérifier sur ce transport aussi, car
   * c'est exactement le jeton qu'un client a sous la main au moment de se
   * connecter.
   */
  it('refuse un jeton de rafraîchissement présenté comme jeton d’accès', async () => {
    const { authenticate, tokens } = build();

    const refresh = await tokens.signRefresh({
      userId: '99999999-0003-4000-8000-000000000003',
      jti: '44444444-4444-4444-8444-444444444444',
      familyId: '55555555-5555-4555-8555-555555555555',
    });

    expect(await refusalOf(authenticate({ token: refresh.token }))).toBe('UNAUTHENTICATED');
  });

  it('distingue un jeton expiré, pour que le client rafraîchisse', async () => {
    const { tokenFor } = build({ accessTtlMinutes: 1 });
    const token = await tokenFor('OPERATEUR', NIA);

    // Le vérificateur lit l'horloge injectée au service de jetons ; celle du
    // handshake reste figée, seule l'expiration franchit le temps.
    const later = build({ now: new Date(NOW.getTime() + 2 * 60_000) });

    expect(await refusalOf(later.authenticate({ token }))).toBe('TOKEN_EXPIRED');
  });

  it('refuse un compte devant changer son mot de passe', async () => {
    const { authenticate, tokenFor } = build();
    const token = await tokenFor('OPERATEUR', NIA, true);

    expect(await refusalOf(authenticate({ token }))).toBe('PASSWORD_CHANGE_REQUIRED');
  });

  /**
   * PRD.md §1 : l'`ANALYSTE` n'a « pas de temps réel ». La matrice le traduit
   * par l'absence de `read position` ; le handshake est le seul endroit où la
   * règle peut s'appliquer sur un transport permanent.
   */
  it('refuse l’analyste et le compte machine', async () => {
    const { authenticate, tokenFor } = build();

    expect(await refusalOf(authenticate({ token: await tokenFor('ANALYSTE', CMD) }))).toBe(
      'FORBIDDEN',
    );
    expect(await refusalOf(authenticate({ token: await tokenFor('TERMINAL', NIA) }))).toBe(
      'FORBIDDEN',
    );
  });
});

describe('handshake — acceptation', () => {
  it('résout la portée de l’opérateur à sa seule unité', async () => {
    const { authenticate, tokenFor } = build();

    const state = await authenticate({ token: await tokenFor('OPERATEUR', NIA) });

    expect(state.scope).toEqual({ all: false, unitIds: [NIA] });
    expect(state.user.role).toBe('OPERATEUR');
    expect(state.connectedAt).toEqual(NOW);
  });

  it('descend l’arborescence pour le commandant du groupement', async () => {
    const { authenticate, tokenFor } = build();

    const state = await authenticate({ token: await tokenFor('COMMANDANT', CMD) });

    expect(state.scope).toEqual({ all: false, unitIds: [CMD, NIA, TIL] });
  });

  it('donne à l’administrateur une portée totale', async () => {
    const { authenticate, tokenFor } = build();

    const state = await authenticate({ token: await tokenFor('ADMIN', CMD) });

    expect(state.scope).toEqual({ all: true });
  });

  /**
   * Le socket ne survit pas au jeton (SECURITY.md §1). Sans cette date, une
   * connexion ouverte garderait indéfiniment l'autorisation d'un jeton de
   * quinze minutes.
   */
  it('retient l’expiration du jeton', async () => {
    const { authenticate, tokenFor } = build({ accessTtlMinutes: 15 });

    const state = await authenticate({ token: await tokenFor('OPERATEUR', NIA) });

    expect(state.expiresAt).toEqual(new Date(NOW.getTime() + 15 * 60_000));
  });
});
