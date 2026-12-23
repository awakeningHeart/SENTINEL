// Durcissement du transport (TASKS.md 8.1, SECURITY.md §4).
//
// Quatre protections qui ont ceci de commun qu'aucune fonctionnalité ne les
// exerce : personne ne remarque qu'un en-tête a disparu, qu'une origine
// étrangère est devenue acceptable ou qu'une limite a été montée trop tard
// dans la chaîne. Elles ne se constatent qu'ici.

import { hashSecret } from '@sentinel/shared/crypto';
import request from 'supertest';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { BODY_LIMITS, MAX_REQUEST_BYTES } from '../src/http/body';
import { CMD, buildHarness, errorBody } from './helpers/build-app';
import type { Harness } from './helpers/build-app';

const PASSWORD = 'Zephyr-4291-Dune';

let passwordHash: string;
let decoyHash: string;

beforeAll(async () => {
  passwordHash = await hashSecret(PASSWORD);
  decoyHash = await hashSecret('leurre');
}, 30_000);

/** Horloge du limiteur, en millisecondes, avancée à la main par les cas. */
let clockMs: number;

function build(rateLimit?: {
  global: { ratePerMinute: number; burst: number };
  login: { ratePerMinute: number; burst: number };
}): Harness {
  return buildHarness({
    decoyHash,
    users: [{ username: 'admin', passwordHash, role: 'ADMIN', unitId: CMD }],
    ...(rateLimit ? { rateLimit: { ...rateLimit, now: () => clockMs } } : {}),
  });
}

let harness: Harness;

beforeEach(() => {
  clockMs = 1_700_000_000_000;
  harness = build();
});

describe('en-têtes de sécurité', () => {
  it('pose ceux de helmet sur une réponse ordinaire', async () => {
    const response = await request(harness.app).get('/health');

    expect(response.status).toBe(200);
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['content-security-policy']).toContain("default-src 'self'");
    expect(response.headers['strict-transport-security']).toBeDefined();
  });

  it('n’annonce pas la pile technique', async () => {
    const response = await request(harness.app).get('/health');

    expect(response.headers['x-powered-by']).toBeUndefined();
  });

  it('déclare la ressource lisible depuis une autre origine', async () => {
    // Le poste sert le frontend sur 3000 et l'API sur 4000 : `same-origin`,
    // le défaut de helmet, dirait le contraire de ce que le déploiement fait.
    const response = await request(harness.app).get('/health');

    expect(response.headers['cross-origin-resource-policy']).toBe('cross-origin');
  });
});

describe('CORS', () => {
  it('autorise l’origine du poste', async () => {
    const response = await request(harness.app)
      .get('/health')
      .set('Origin', 'http://localhost:3000');

    expect(response.headers['access-control-allow-origin']).toBe('http://localhost:3000');
    expect(response.headers['access-control-allow-credentials']).toBe('true');
  });

  it('ne renvoie jamais l’origine reçue, fût-elle étrangère', async () => {
    // L'en-tête est une **déclaration**, pas une réponse : il nomme toujours
    // l'origine du poste, quelle que soit celle qui demande. C'est ensuite le
    // navigateur qui compare et jette. Le défaut classique est de renvoyer
    // l'origine reçue — ce qui autorise tout le monde en ayant l'air de
    // filtrer, et ce cas est là pour qu'on ne le réintroduise pas.
    const response = await request(harness.app)
      .get('/health')
      .set('Origin', 'http://poste-etranger.example');

    expect(response.headers['access-control-allow-origin']).toBe('http://localhost:3000');
  });
});

describe('taille des corps', () => {
  it('accorde les paliers déclarés et le plafond global', () => {
    // Deux valeurs, deux unités, une seule vérité : le plafond en octets doit
    // être la traduction du plus haut palier, sinon l'un des deux refuse ce
    // que l'autre accepte.
    expect(BODY_LIMITS.geometry).toBe('256kb');
    expect(MAX_REQUEST_BYTES).toBe(256 * 1_024);
  });

  it('refuse un corps annoncé au-delà du plafond, sans le lire', async () => {
    const response = await request(harness.app)
      .post('/auth/login')
      .set('Content-Type', 'application/json')
      .set('Content-Length', String(MAX_REQUEST_BYTES + 1))
      .send('{}');

    expect(response.status).toBe(413);
    expect(errorBody(response).code).toBe('BAD_REQUEST');
  });

  it('refuse un corps au-delà du palier de la route', async () => {
    // La connexion accepte quatre kilooctets : de quoi porter un identifiant
    // et un mot de passe, rien de plus.
    const oversized = { username: 'admin', password: 'x'.repeat(8 * 1_024) };

    const response = await request(harness.app).post('/auth/login').send(oversized);

    expect(response.status).toBe(413);
    expect(errorBody(response).code).toBe('BAD_REQUEST');
    // Le message de `body-parser` recopie le fragment fautif — donc le mot de
    // passe. Rien de tout cela ne doit sortir.
    expect(JSON.stringify(response.body)).not.toContain('xxxx');
  });
});

describe('limitation de débit', () => {
  it('laisse passer la réserve puis refuse, avec le délai à attendre', async () => {
    harness = build({
      global: { ratePerMinute: 60, burst: 3 },
      login: { ratePerMinute: 60, burst: 60 },
    });

    for (let i = 0; i < 3; i += 1) {
      expect((await request(harness.app).get('/health')).status).toBe(200);
    }

    const refused = await request(harness.app).get('/health');

    expect(refused.status).toBe(429);
    expect(errorBody(refused).code).toBe('RATE_LIMITED');
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('se rétablit au rythme annoncé', async () => {
    harness = build({
      global: { ratePerMinute: 60, burst: 2 },
      login: { ratePerMinute: 60, burst: 60 },
    });

    await request(harness.app).get('/health');
    await request(harness.app).get('/health');
    expect((await request(harness.app).get('/health')).status).toBe(429);

    // Soixante jetons par minute : une seconde en rend un.
    clockMs += 1_000;

    expect((await request(harness.app).get('/health')).status).toBe(200);
  });

  it('serre la connexion plus que le reste', async () => {
    harness = build({
      global: { ratePerMinute: 600, burst: 600 },
      login: { ratePerMinute: 2, burst: 2 },
    });

    await request(harness.app).post('/auth/login').send({ username: 'admin', password: 'faux' });
    await request(harness.app).post('/auth/login').send({ username: 'admin', password: 'faux' });

    const refused = await request(harness.app)
      .post('/auth/login')
      .send({ username: 'admin', password: PASSWORD });

    expect(refused.status).toBe(429);
    // Le seau de la connexion ne ferme que la connexion : une session déjà
    // ouverte continue de travailler pendant qu'on bloque un essayeur.
    expect((await request(harness.app).get('/health')).status).toBe(200);
  });

  it('ne compte pas les pré-vérifications du navigateur', async () => {
    // Une page qui appelle l'API émet un `OPTIONS` avant chaque requête
    // porteuse d'en-tête d'autorisation. Les compter reviendrait à rationner
    // un navigateur pour son propre protocole.
    harness = build({
      global: { ratePerMinute: 60, burst: 2 },
      login: { ratePerMinute: 60, burst: 60 },
    });

    for (let i = 0; i < 5; i += 1) {
      await request(harness.app)
        .options('/fleet')
        .set('Origin', 'http://localhost:3000')
        .set('Access-Control-Request-Method', 'GET');
    }

    expect((await request(harness.app).get('/health')).status).toBe(200);
  });

  it('refuse sans consommer : un client en boucle se rétablit quand même', async () => {
    harness = build({
      global: { ratePerMinute: 60, burst: 1 },
      login: { ratePerMinute: 60, burst: 60 },
    });

    await request(harness.app).get('/health');

    // Dix refus d'affilée. Si chacun prélevait un jeton, la dette repousserait
    // le rétablissement de dix secondes.
    for (let i = 0; i < 10; i += 1) {
      expect((await request(harness.app).get('/health')).status).toBe(429);
    }

    clockMs += 1_000;

    expect((await request(harness.app).get('/health')).status).toBe(200);
  });
});
