import type { SessionUser } from '@sentinel/shared';
import { describe, expect, it, vi } from 'vitest';

import { createSessionRuntime } from '../lib/session/create';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const UNIT_ID = '22222222-2222-4222-8222-222222222222';

const OPERATEUR: SessionUser = {
  id: USER_ID,
  username: 'operateur',
  fullName: 'Amina Sow',
  role: 'OPERATEUR',
  unitId: UNIT_ID,
  mustChangePassword: false,
};

function authResponse(user: SessionUser = OPERATEUR) {
  return {
    user,
    accessToken: 'jeton-abc',
    accessTokenExpiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
  };
}

type Route = () => Response;

/**
 * Faux serveur d'authentification.
 *
 * Le magasin est éprouvé à travers le runtime complet — coffre, client HTTP,
 * points d'entrée — et non avec des dépendances simulées une à une : c'est
 * l'enchaînement `refresh` puis jeton puis `/auth/me` qui porte le
 * comportement, et le simuler reviendrait à tester le test.
 */
function server(routes: Partial<Record<string, Route>>) {
  const seen: string[] = [];

  const fetchImpl = vi.fn((input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const key = `${init?.method ?? 'GET'} ${url.pathname}`;
    seen.push(key);

    const route = routes[key];
    if (route === undefined) throw new Error(`route non prévue : ${key}`);

    return Promise.resolve(route());
  }) as unknown as typeof fetch;

  return { fetchImpl, seen };
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const noSession = (): Response =>
  json(401, { error: 'authentification requise', code: 'UNAUTHENTICATED' });

const scopedToUnit = (): Response =>
  json(200, { user: OPERATEUR, scope: { all: false, unitIds: [UNIT_ID] } });

describe('magasin de session', () => {
  it('part de « on ne sait pas »', () => {
    const { fetchImpl } = server({});
    const { store } = createSessionRuntime({ baseUrl: 'http://api', fetch: fetchImpl });

    // Ni connecté ni déconnecté : le premier rendu ne doit renvoyer personne
    // vers l'écran de connexion avant d'avoir posé la question au serveur.
    expect(store.getState().status).toBe('unknown');
  });

  it("conclut à l'absence de session quand le serveur le dit", async () => {
    const { fetchImpl } = server({ 'POST /auth/refresh': noSession });
    const { store } = createSessionRuntime({ baseUrl: 'http://api', fetch: fetchImpl });

    await store.getState().restore();

    expect(store.getState().status).toBe('anonymous');
    expect(store.getState().error).toBeNull();
  });

  it('restaure une session à partir du seul cookie', async () => {
    // Le jeton d'accès ne survit pas au rechargement — il ne vit qu'en
    // mémoire (SECURITY.md §1). Le cookie de rafraîchissement, si.
    const { fetchImpl, seen } = server({
      'POST /auth/refresh': () => json(200, authResponse()),
      'GET /auth/me': scopedToUnit,
    });
    const { store, vault } = createSessionRuntime({ baseUrl: 'http://api', fetch: fetchImpl });

    await store.getState().restore();

    expect(store.getState().status).toBe('active');
    expect(store.getState().user).toEqual(OPERATEUR);
    expect(store.getState().scope).toEqual({ all: false, unitIds: [UNIT_ID] });
    expect(vault.peek()?.token).toBe('jeton-abc');
    expect(seen).toEqual(['POST /auth/refresh', 'GET /auth/me']);
  });

  it("ne rafraîchit qu'une fois malgré deux restaurations simultanées", async () => {
    // Le double montage d'effet du mode strict de React : deux
    // `POST /auth/refresh` de suite rejoueraient un `jti` déjà consommé, et le
    // serveur révoquerait la famille entière (SECURITY.md §1).
    const { fetchImpl, seen } = server({
      'POST /auth/refresh': () => json(200, authResponse()),
      'GET /auth/me': scopedToUnit,
    });
    const { store } = createSessionRuntime({ baseUrl: 'http://api', fetch: fetchImpl });

    await Promise.all([store.getState().restore(), store.getState().restore()]);

    expect(seen.filter((call) => call === 'POST /auth/refresh')).toHaveLength(1);
    expect(store.getState().status).toBe('active');
  });

  it("distingue un serveur muet d'une session absente", async () => {
    const { fetchImpl } = server({
      'POST /auth/refresh': () => {
        throw new TypeError('failed to fetch');
      },
    });
    const { store } = createSessionRuntime({ baseUrl: 'http://api', fetch: fetchImpl });

    await store.getState().restore();

    // « Injoignable », pas « déconnecté » : envoyer l'opérateur sur l'écran de
    // connexion lui ferait croire que sa session a expiré, et ce formulaire
    // n'aboutirait pas davantage.
    expect(store.getState().status).toBe('unreachable');
    expect(store.getState().error).toBe('serveur injoignable');
  });

  it('bloque un compte devant changer de mot de passe', async () => {
    const contraint: SessionUser = { ...OPERATEUR, mustChangePassword: true };
    const { fetchImpl } = server({
      'POST /auth/login': () => json(200, authResponse(contraint)),
      'GET /auth/me': () =>
        json(200, { user: contraint, scope: { all: false, unitIds: [UNIT_ID] } }),
    });
    const { store } = createSessionRuntime({ baseUrl: 'http://api', fetch: fetchImpl });

    await store.getState().signIn({ username: 'operateur', password: 'motdepasse' });

    // Session ouverte, mais pas utilisable : la garde y conduit l'écran de
    // changement plutôt que la carte.
    expect(store.getState().status).toBe('password-change-required');
    expect(store.getState().user).toEqual(contraint);
  });

  it("rend le motif du refus tel que le serveur l'a formulé", async () => {
    const { fetchImpl } = server({
      'POST /auth/login': () =>
        json(401, {
          error: 'compte verrouillé, réessayez dans 15 minutes',
          code: 'ACCOUNT_LOCKED',
        }),
    });
    const { store } = createSessionRuntime({ baseUrl: 'http://api', fetch: fetchImpl });

    const opened = await store.getState().signIn({ username: 'operateur', password: 'faux' });

    expect(opened).toBe(false);
    expect(store.getState().status).toBe('anonymous');
    expect(store.getState().error).toBe('compte verrouillé, réessayez dans 15 minutes');
  });

  it('refuse la session si le jeton fraîchement émis ne fonctionne pas', async () => {
    // Horloge décalée, clé tournée entre-temps : `/auth/me` est le premier
    // usage réel du jeton, et c'est là que ça doit se voir.
    const { fetchImpl } = server({
      'POST /auth/login': () => json(200, authResponse()),
      'GET /auth/me': noSession,
      'POST /auth/refresh': noSession,
    });
    const { store, vault } = createSessionRuntime({ baseUrl: 'http://api', fetch: fetchImpl });

    await store.getState().signIn({ username: 'operateur', password: 'motdepasse' });

    expect(store.getState().status).toBe('anonymous');
    expect(vault.peek()).toBeNull();
  });

  it('oublie tout à la déconnexion', async () => {
    const { fetchImpl } = server({
      'POST /auth/refresh': () => json(200, authResponse()),
      'GET /auth/me': scopedToUnit,
      'POST /auth/logout': () => new Response(null, { status: 204 }),
    });
    const { store, vault } = createSessionRuntime({ baseUrl: 'http://api', fetch: fetchImpl });

    await store.getState().restore();
    await store.getState().signOut();

    expect(store.getState().status).toBe('anonymous');
    expect(store.getState().user).toBeNull();
    expect(store.getState().scope).toBeNull();
    expect(vault.peek()).toBeNull();
  });

  it('se déconnecte même si le serveur ne répond pas', async () => {
    const { fetchImpl } = server({
      'POST /auth/refresh': () => json(200, authResponse()),
      'GET /auth/me': scopedToUnit,
      'POST /auth/logout': () => {
        throw new TypeError('failed to fetch');
      },
    });
    const { store, vault } = createSessionRuntime({ baseUrl: 'http://api', fetch: fetchImpl });

    await store.getState().restore();
    await store.getState().signOut();

    // L'écran ne doit pas rester ouvert sur des données que l'opérateur
    // voulait justement quitter.
    expect(store.getState().status).toBe('anonymous');
    expect(vault.peek()).toBeNull();
  });

  it('ferme la session quand le coffre la perd en cours de route', async () => {
    let revoked = false;
    const { fetchImpl } = server({
      'POST /auth/refresh': () => (revoked ? noSession() : json(200, authResponse())),
      'GET /auth/me': scopedToUnit,
    });
    const { store, vault } = createSessionRuntime({ baseUrl: 'http://api', fetch: fetchImpl });

    await store.getState().restore();
    expect(store.getState().status).toBe('active');

    // Session révoquée côté serveur — mot de passe changé depuis un autre
    // poste, compte désactivé. Le prochain rafraîchissement le découvre.
    revoked = true;
    expect(await vault.renew()).toBeNull();

    expect(store.getState().status).toBe('anonymous');
    expect(store.getState().error).toBe('session expirée');
  });
});

describe('changement de mot de passe', () => {
  const CONTRAINT: SessionUser = { ...OPERATEUR, mustChangePassword: true };

  const NOUVEAU = { currentPassword: 'ancien-secret-2024', newPassword: 'Zephyr-Kandadji-71' };

  /** Session ouverte, bloquée sur le changement imposé — l'état du seed. */
  async function ouvreSessionContrainte(onChange: () => Response) {
    const { fetchImpl, seen } = server({
      'POST /auth/login': () => json(200, authResponse(CONTRAINT)),
      'GET /auth/me': () =>
        json(200, { user: CONTRAINT, scope: { all: false, unitIds: [UNIT_ID] } }),
      'POST /auth/change-password': onChange,
      'POST /auth/refresh': noSession,
    });

    const runtime = createSessionRuntime({ baseUrl: 'http://api', fetch: fetchImpl });
    await runtime.store.getState().signIn({ username: 'operateur', password: 'motdepasse' });

    return { ...runtime, seen };
  }

  it('ferme la session après un changement accepté', async () => {
    const { store, vault } = await ouvreSessionContrainte(
      () => new Response(null, { status: 204 }),
    );

    const result = await store.getState().changePassword(NOUVEAU);

    expect(result).toEqual({ ok: true });
    // Le serveur révoque toutes les sessions, celle-ci comprise
    // (SECURITY.md §1) : garder le jeton local ferait échouer le prochain
    // appel sans que rien n'en explique la raison.
    expect(store.getState().status).toBe('anonymous');
    expect(store.getState().user).toBeNull();
    expect(vault.peek()).toBeNull();
  });

  it('conserve la session quand le mot de passe actuel est faux', async () => {
    const { store } = await ouvreSessionContrainte(() =>
      json(401, { error: 'identifiants invalides', code: 'INVALID_CREDENTIALS' }),
    );

    const result = await store.getState().changePassword(NOUVEAU);

    // L'opérateur doit pouvoir reprendre sa saisie. Le renvoyer à l'écran de
    // connexion masquerait le motif — et le compte se rapproche pourtant du
    // verrouillage, puisque le serveur compte cet échec comme une connexion
    // manquée.
    expect(result).toEqual({
      ok: false,
      field: 'currentPassword',
      message: 'identifiants invalides',
    });
    expect(store.getState().status).toBe('password-change-required');
    expect(store.getState().busy).toBe(false);
  });

  it('rend le motif exact du refus de politique', async () => {
    const { store } = await ouvreSessionContrainte(() =>
      json(422, {
        error: 'mot de passe refusé',
        code: 'VALIDATION_FAILED',
        details: [
          {
            path: 'newPassword',
            message: 'mot de passe trop courant : il figure parmi les premiers essayés',
          },
        ],
      }),
    );

    const result = await store.getState().changePassword(NOUVEAU);

    // Le message du détail, pas le « mot de passe refusé » générique : c'est
    // la règle enfreinte qui dit quoi corriger.
    expect(result).toEqual({
      ok: false,
      field: 'newPassword',
      message: 'mot de passe trop courant : il figure parmi les premiers essayés',
    });
    expect(store.getState().status).toBe('password-change-required');
  });

  it('retombe sur le message général si le détail manque', async () => {
    const { store } = await ouvreSessionContrainte(() =>
      json(422, { error: 'mot de passe refusé', code: 'VALIDATION_FAILED' }),
    );

    const result = await store.getState().changePassword(NOUVEAU);

    expect(result).toEqual({ ok: false, field: 'newPassword', message: 'mot de passe refusé' });
  });

  it('ferme la session si elle est morte pendant la saisie', async () => {
    const { store, vault } = await ouvreSessionContrainte(noSession);

    const result = await store.getState().changePassword(NOUVEAU);

    expect(result.ok).toBe(false);
    expect(store.getState().status).toBe('anonymous');
    expect(vault.peek()).toBeNull();
  });
});
