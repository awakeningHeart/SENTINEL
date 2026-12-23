// Routes d'authentification, de bout en bout (TASKS.md 2.1).
//
// Ce que seul un test HTTP peut établir : les attributs du cookie, les codes
// de statut, la forme des réponses d'erreur, et le fait qu'aucune de ces
// routes ne laisse fuir ce qu'elle sait.

import { REFRESH_COOKIE_NAME, REFRESH_COOKIE_PATH } from '@sentinel/shared';
import { hashSecret } from '@sentinel/shared/crypto';
import request from 'supertest';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  authBody,
  buildHarness,
  errorBody,
  refreshCookieOf,
  refreshValueOf,
} from './helpers/build-app';
import type { Harness } from './helpers/build-app';
import { CMD, NIA, TIL } from './helpers/build-app';

const PASSWORD = 'Zephyr-4291-Dune';
const NEW_PASSWORD = 'Harmattan-7712-Sel';

let passwordHash: string;
let decoyHash: string;

beforeAll(async () => {
  passwordHash = await hashSecret(PASSWORD);
  decoyHash = await hashSecret('leurre');
}, 30_000);

let harness: Harness;

beforeEach(() => {
  harness = buildHarness({
    decoyHash,
    users: [
      { username: 'admin', passwordHash, role: 'ADMIN', unitId: CMD },
      { username: 'commandant', passwordHash, role: 'COMMANDANT', unitId: CMD },
      { username: 'operateur.niamey', passwordHash, role: 'OPERATEUR', unitId: NIA },
      { username: 'operateur.tillaberi', passwordHash, role: 'OPERATEUR', unitId: TIL },
      { username: 'analyste', passwordHash, role: 'ANALYSTE', unitId: CMD },
      { username: 'terminal.demo', passwordHash, role: 'TERMINAL', unitId: NIA },
      {
        username: 'nouveau',
        passwordHash,
        role: 'OPERATEUR',
        unitId: NIA,
        mustChangePassword: true,
      },
    ],
  });
});

function login(username: string, password = PASSWORD) {
  return request(harness.app).post('/auth/login').send({ username, password });
}

describe('POST /auth/login', () => {
  it("ouvre une session et renvoie le jeton d'accès dans le corps", async () => {
    const response = await login('operateur.niamey');

    expect(response.status).toBe(200);
    expect(authBody(response).user).toMatchObject({
      username: 'operateur.niamey',
      role: 'OPERATEUR',
    });
    expect(authBody(response).accessToken).toEqual(expect.any(String));
    expect(authBody(response).accessTokenExpiresAt).toBe('2026-08-12T10:15:00.000Z');
  });

  /** SECURITY.md §1 : le jeton d'accès reste en mémoire, jamais dans un cookie. */
  it("ne pose aucun cookie pour le jeton d'accès", async () => {
    const response = await login('operateur.niamey');

    expect(authBody(response).accessToken).not.toBe(refreshValueOf(response));
    expect(refreshCookieOf(response)).not.toContain(authBody(response).accessToken);
  });

  it('ne renvoie jamais empreinte ni compteur de verrouillage', async () => {
    const response = await login('operateur.niamey');

    const serialized = JSON.stringify(response.body);
    expect(serialized).not.toContain('$argon2');
    expect(serialized).not.toContain('failedLoginCount');
    expect(serialized).not.toContain('lockedUntil');
  });

  describe('cookie de rafraîchissement (SECURITY.md §1)', () => {
    it('est httpOnly, Secure, SameSite=Strict et limité à /auth', async () => {
      const cookie = refreshCookieOf(await login('operateur.niamey'));

      expect(cookie).toBeDefined();
      expect(cookie).toContain('HttpOnly');
      expect(cookie).toContain('Secure');
      expect(cookie).toContain('SameSite=Strict');
      expect(cookie).toContain(`Path=${REFRESH_COOKIE_PATH}`);
    });

    it('expire dans sept jours', async () => {
      const cookie = refreshCookieOf(await login('operateur.niamey'));

      expect(cookie).toContain('Expires=');
      const expires = /Expires=([^;]+)/.exec(cookie ?? '')?.[1];
      expect(new Date(expires ?? '').toISOString()).toBe('2026-08-19T10:00:00.000Z');
    });
  });

  describe('refus', () => {
    it.each([
      ['un compte inconnu', 'fantome', PASSWORD],
      ['un mot de passe erroné', 'operateur.niamey', 'Mauvais-4291-Dune'],
    ])('répond 401 sans distinction pour %s', async (_label, username, password) => {
      const response = await login(username, password);

      expect(response.status).toBe(401);
      expect(response.body).toEqual({
        error: 'identifiants invalides',
        code: 'INVALID_CREDENTIALS',
      });
    });

    it('répond 400 sur un corps illisible, sans compter comme une tentative', async () => {
      const response = await request(harness.app).post('/auth/login').send({ username: 'admin' });

      expect(response.status).toBe(400);
      // Aucun compte à qui attribuer l'échec : rien n'est journalisé.
      expect(harness.actions()).toEqual([]);
    });

    it('refuse un champ en trop dans le corps', async () => {
      const response = await request(harness.app)
        .post('/auth/login')
        .send({ username: 'operateur.niamey', password: PASSWORD, role: 'ADMIN' });

      expect(response.status).toBe(400);
    });

    it('répond 403 à un compte machine', async () => {
      const response = await login('terminal.demo');

      expect(response.status).toBe(403);
    });
  });
});

describe('POST /auth/refresh', () => {
  it("fait tourner le cookie et rend un nouveau jeton d'accès", async () => {
    const first = await login('operateur.niamey');
    const cookie = refreshValueOf(first);

    harness.setClock('2026-08-12T10:10:00.000Z');
    const second = await request(harness.app)
      .post('/auth/refresh')
      .set('Cookie', `${REFRESH_COOKIE_NAME}=${cookie}`);

    expect(second.status).toBe(200);
    expect(refreshValueOf(second)).not.toBe(cookie);
    expect(authBody(second).accessTokenExpiresAt).toBe('2026-08-12T10:25:00.000Z');
  });

  it('répond 401 sans cookie', async () => {
    const response = await request(harness.app).post('/auth/refresh');

    expect(response.status).toBe(401);
  });

  /**
   * Un cookie refusé doit disparaître du navigateur : sinon chaque tentative
   * suivante rejouerait le même jeton mort et finirait par ressembler à une
   * réutilisation frauduleuse.
   */
  it('efface le cookie quand le rafraîchissement échoue', async () => {
    const response = await request(harness.app)
      .post('/auth/refresh')
      .set('Cookie', `${REFRESH_COOKIE_NAME}=pas-un-jeton`);

    expect(response.status).toBe(401);
    expect(refreshCookieOf(response)).toMatch(/=;|Expires=Thu, 01 Jan 1970/);
  });

  it('révoque la famille au rejeu et refuse les deux jetons', async () => {
    const first = await login('operateur.niamey');
    const original = refreshValueOf(first);

    const rotated = await request(harness.app)
      .post('/auth/refresh')
      .set('Cookie', `${REFRESH_COOKIE_NAME}=${original}`);

    const replay = await request(harness.app)
      .post('/auth/refresh')
      .set('Cookie', `${REFRESH_COOKIE_NAME}=${original}`);
    expect(replay.status).toBe(401);

    const afterReplay = await request(harness.app)
      .post('/auth/refresh')
      .set('Cookie', `${REFRESH_COOKIE_NAME}=${refreshValueOf(rotated)}`);
    expect(afterReplay.status).toBe(401);

    expect(harness.actions()).toContain('REFRESH_REPLAYED');
  });
});

describe('POST /auth/logout', () => {
  it('efface le cookie et révoque la session', async () => {
    const session = await login('operateur.niamey');
    const cookie = refreshValueOf(session);

    const response = await request(harness.app)
      .post('/auth/logout')
      .set('Cookie', `${REFRESH_COOKIE_NAME}=${cookie}`);

    expect(response.status).toBe(204);
    expect(refreshCookieOf(response)).toBeDefined();

    const after = await request(harness.app)
      .post('/auth/refresh')
      .set('Cookie', `${REFRESH_COOKIE_NAME}=${cookie}`);
    expect(after.status).toBe(401);
  });

  it('répond 204 même sans session', async () => {
    expect((await request(harness.app).post('/auth/logout')).status).toBe(204);
  });
});

describe('GET /auth/me', () => {
  it('répond 401 sans jeton', async () => {
    const response = await request(harness.app).get('/auth/me');

    expect(response.status).toBe(401);
    expect(errorBody(response).code).toBe('UNAUTHENTICATED');
  });

  it.each([
    ['sans le schéma Bearer', 'abcdef'],
    ['avec un schéma inconnu', 'Basic abcdef'],
    ['avec un Bearer vide', 'Bearer '],
  ])('répond 401 %s', async (_label, header) => {
    const response = await request(harness.app).get('/auth/me').set('Authorization', header);

    expect(response.status).toBe(401);
  });

  it('rend la session et la portée calculée par le serveur', async () => {
    const body = authBody(await login('operateur.niamey'));

    const response = await request(harness.app)
      .get('/auth/me')
      .set('Authorization', `Bearer ${body.accessToken}`);

    expect(response.status).toBe(200);
    expect(authBody(response).user).toMatchObject({ username: 'operateur.niamey', unitId: NIA });
    expect(authBody(response).scope).toEqual({ all: false, unitIds: [NIA] });
  });

  it("affranchit l'administrateur de toute portée", async () => {
    const body = authBody(await login('admin'));

    const response = await request(harness.app)
      .get('/auth/me')
      .set('Authorization', `Bearer ${body.accessToken}`);

    expect(authBody(response).scope).toEqual({ all: true });
  });

  describe('jeton expiré', () => {
    it("se distingue d'un jeton invalide par son code", async () => {
      const body = authBody(await login('operateur.niamey'));

      harness.setClock('2026-08-12T10:15:01.000Z');
      const expired = await request(harness.app)
        .get('/auth/me')
        .set('Authorization', `Bearer ${body.accessToken}`);

      // Le frontend rafraîchit en silence sur TOKEN_EXPIRED, il renvoie à
      // l'écran de connexion sur UNAUTHENTICATED.
      expect(expired.status).toBe(401);
      expect(errorBody(expired).code).toBe('TOKEN_EXPIRED');

      const forged = await request(harness.app)
        .get('/auth/me')
        .set('Authorization', 'Bearer eyJhbGciOiJIUzI1NiJ9.abc.def');
      expect(errorBody(forged).code).toBe('UNAUTHENTICATED');
    });
  });
});

describe('changement obligatoire à la première connexion (SECURITY.md §1)', () => {
  /**
   * L'obligation doit être portée par le serveur. Portée par l'interface
   * seule, elle se contournerait en appelant l'API directement — et les six
   * comptes du seed partent tous avec ce drapeau levé.
   */
  it('ferme toutes les routes sauf le changement lui-même', async () => {
    const body = authBody(await login('nouveau'));
    expect(body.user.mustChangePassword).toBe(true);

    const blocked = await request(harness.app)
      .get('/admin/audit')
      .set('Authorization', `Bearer ${body.accessToken}`);

    expect(blocked.status).toBe(403);
    expect(errorBody(blocked).code).toBe('PASSWORD_CHANGE_REQUIRED');
  });

  it('laisse passer /auth/me, qui sert à afficher la contrainte', async () => {
    const body = authBody(await login('nouveau'));

    const response = await request(harness.app)
      .get('/auth/me')
      .set('Authorization', `Bearer ${body.accessToken}`);

    expect(response.status).toBe(200);
    expect(authBody(response).user.mustChangePassword).toBe(true);
  });

  it('accepte le changement, puis délivre un jeton sans contrainte', async () => {
    const first = await login('nouveau');

    const changed = await request(harness.app)
      .post('/auth/change-password')
      .set('Authorization', `Bearer ${authBody(first).accessToken}`)
      .send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD });

    expect(changed.status).toBe(204);

    const second = await login('nouveau', NEW_PASSWORD);
    expect(authBody(second).user.mustChangePassword).toBe(false);

    const allowed = await request(harness.app)
      .get('/auth/me')
      .set('Authorization', `Bearer ${authBody(second).accessToken}`);
    expect(allowed.status).toBe(200);
  });

  it('refuse un nouveau mot de passe hors politique, en disant pourquoi', async () => {
    const body = authBody(await login('nouveau'));

    const response = await request(harness.app)
      .post('/auth/change-password')
      .set('Authorization', `Bearer ${body.accessToken}`)
      .send({ currentPassword: PASSWORD, newPassword: 'Password2024' });

    expect(response.status).toBe(422);
    expect(JSON.stringify(errorBody(response).details)).toMatch(/trop courant/);
  });

  it("exige un jeton : la route n'est pas ouverte aux anonymes", async () => {
    const response = await request(harness.app)
      .post('/auth/change-password')
      .send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD });

    expect(response.status).toBe(401);
  });
});

describe('verrouillage vu du réseau', () => {
  it('répond 423 avec le délai restant après cinq échecs', async () => {
    for (let i = 0; i < 5; i += 1) await login('operateur.niamey', 'Mauvais-4291-Dune');

    const response = await login('operateur.niamey');

    expect(response.status).toBe(423);
    expect(response.body).toMatchObject({
      code: 'ACCOUNT_LOCKED',
      details: { retryAfterSeconds: 900 },
    });
  });
});

describe('surface exposée', () => {
  it('ne divulgue pas la pile technique', async () => {
    const response = await request(harness.app).get('/health');

    expect(response.headers['x-powered-by']).toBeUndefined();
  });

  it('répond à /health sans authentification', async () => {
    const response = await request(harness.app).get('/health');

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ service: 'api', status: 'ok' });
  });

  /** SECURITY.md §4 : CORS restreint à l'origine du frontend, jamais `*`. */
  it("n'autorise en CORS que l'origine du frontend", async () => {
    const allowed = await request(harness.app)
      .get('/health')
      .set('Origin', 'http://localhost:3000');
    expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:3000');

    const rejected = await request(harness.app)
      .get('/health')
      .set('Origin', 'http://attaquant.example');
    expect(rejected.headers['access-control-allow-origin']).not.toBe('http://attaquant.example');
    expect(rejected.headers['access-control-allow-origin']).not.toBe('*');
  });
});
