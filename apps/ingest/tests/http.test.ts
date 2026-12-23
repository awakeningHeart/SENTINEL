import { DEVICE_KEY_PREFIX_LENGTH, generateDeviceKey, hashSecret } from '@sentinel/shared/crypto';
import request from 'supertest';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createApp } from '../src/app';
import { createDeviceAuthenticator } from '../src/devices/authenticator';
import type { DeviceRecord } from '../src/devices/authenticator';
import { createRateLimiter } from '../src/devices/rate-limit';
import { logger } from '../src/logger';
import type { MessageIngestor } from '../src/messages/ingest-messages';
import type { PositionIngestor } from '../src/positions/ingest-positions';

const { key: VALID_KEY, prefix: VALID_PREFIX } = generateDeviceKey();
const { key: UNKNOWN_KEY } = generateDeviceKey();

let record: DeviceRecord;

beforeAll(async () => {
  record = { id: 'device-1', keyHash: await hashSecret(VALID_KEY), isRevoked: false };
});

function build(
  options: {
    ratePerMinute?: number;
    burst?: number;
    ingestPositions?: PositionIngestor;
    ingestMessages?: MessageIngestor;
  } = {},
) {
  const authenticator = createDeviceAuthenticator({
    findDeviceByPrefix: (prefix) =>
      Promise.resolve(prefix === VALID_PREFIX && !record.isRevoked ? record : null),
    prefixLength: DEVICE_KEY_PREFIX_LENGTH,
  });

  const limiter = createRateLimiter({
    ratePerMinute: options.ratePerMinute ?? 60,
    burst: options.burst ?? 600,
  });

  return createApp({
    authenticator,
    limiter,
    ingestPositions: options.ingestPositions ?? accept,
    ingestMessages: options.ingestMessages ?? acceptMessage,
  });
}

/** Ingestion neutralisée : ces tests portent sur l'entrée, pas sur l'écriture. */
const accept: PositionIngestor = (body) => {
  const received = Array.isArray(body) ? body.length : 1;
  return Promise.resolve({ received, stored: received, duplicates: 0, rejected: 0 });
};

const acceptMessage: MessageIngestor = () =>
  Promise.resolve({ stored: 1, duplicates: 0, rejected: 0 });

const point = { lat: 13.51, lon: 2.11 };

beforeEach(() => {
  record.isRevoked = false;
  vi.restoreAllMocks();
});

describe('/health', () => {
  it('répond sans clé de terminal', async () => {
    const response = await request(build()).get('/health');

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ service: 'ingest', status: 'ok' });
  });
});

describe('authentification par X-Device-Key', () => {
  it('laisse passer un terminal connu', async () => {
    const response = await request(build())
      .post('/ingest/positions')
      .set('X-Device-Key', VALID_KEY)
      .send([point]);

    expect(response.status).toBe(202);
  });

  it.each([
    ['sans en-tête', undefined],
    ['avec une clé inconnue', UNKNOWN_KEY],
    ['avec une clé mal formée', 'pas-une-clé'],
  ])('refuse une requête %s', async (_label, key) => {
    const agent = request(build()).post('/ingest/positions');
    if (key !== undefined) agent.set('X-Device-Key', key);

    const response = await agent.send([point]);

    expect(response.status).toBe(401);
  });

  it('refuse un terminal révoqué', async () => {
    record.isRevoked = true;

    const response = await request(build())
      .post('/ingest/positions')
      .set('X-Device-Key', VALID_KEY)
      .send([point]);

    expect(response.status).toBe(401);
  });

  /**
   * SECURITY.md §5 : la réponse doit être la même dans tous les cas. Une
   * formulation différente permettrait de découvrir, préfixe par préfixe,
   * quels terminaux existent.
   */
  it('renvoie le même corps quel que soit le motif du refus', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const app = build();

    const unknown = await request(app)
      .post('/ingest/positions')
      .set('X-Device-Key', UNKNOWN_KEY)
      .send([point]);

    record.isRevoked = true;
    const revoked = await request(app)
      .post('/ingest/positions')
      .set('X-Device-Key', VALID_KEY)
      .send([point]);

    expect(unknown.body).toEqual(revoked.body);
    expect(JSON.stringify(revoked.body)).not.toMatch(/révoqu|revoked|inconnu/i);
  });

  it('ne journalise jamais la clé, seulement son préfixe', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    await request(build()).post('/ingest/positions').set('X-Device-Key', UNKNOWN_KEY).send([point]);

    // `JSON.stringify`, pas `.join(' ')` : pino reçoit un objet structuré en
    // premier argument, que la concaténation de chaînes réduirait à
    // « [object Object] » et laisserait passer une clé qui y figurerait.
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain(UNKNOWN_KEY);
    expect(logged).toContain(UNKNOWN_KEY.slice(0, DEVICE_KEY_PREFIX_LENGTH));
  });

  /** Une requête non authentifiée ne doit pas coûter un décodage de corps. */
  it("écarte l'intrus avant même de lire son corps", async () => {
    const response = await request(build())
      .post('/ingest/positions')
      .set('X-Device-Key', UNKNOWN_KEY)
      .set('Content-Type', 'application/json')
      .send('{ ceci n’est pas du JSON');

    expect(response.status).toBe(401);
  });
});

describe('corps de requête', () => {
  /** Un corps illisible est une faute du client, pas une panne du service. */
  it('refuse un JSON invalide en 400, et non en 500', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    const response = await request(build())
      .post('/ingest/positions')
      .set('X-Device-Key', VALID_KEY)
      .set('Content-Type', 'application/json')
      .send('{ "lat": 13.51, ceci est cassé');

    expect(response.status).toBe(400);
  });

  /**
   * `body-parser` recopie le fragment fautif dans le message de son erreur.
   * Le relayer exposerait la charge utile au client (SECURITY.md §5) et
   * inscrirait des coordonnées dans les journaux.
   */
  it('ne renvoie ni ne journalise le corps fautif', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    const response = await request(build())
      .post('/ingest/positions')
      .set('X-Device-Key', VALID_KEY)
      .set('Content-Type', 'application/json')
      .send('{ "lat": 13.51, "lon": 2.11, cassé');

    expect(JSON.stringify(response.body)).not.toContain('13.51');
    expect(JSON.stringify(warn.mock.calls)).not.toContain('13.51');
  });

  it('refuse un corps hors gabarit sans le lire entièrement', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    const response = await request(build())
      .post('/ingest/positions')
      .set('X-Device-Key', VALID_KEY)
      .send(Array.from({ length: 50_000 }, () => point));

    expect(response.status).toBe(413);
  });
});

describe('limitation de débit', () => {
  it('compte les positions du lot, pas les requêtes', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const app = build({ ratePerMinute: 60, burst: 10 });

    const first = await request(app)
      .post('/ingest/positions')
      .set('X-Device-Key', VALID_KEY)
      .send(Array.from({ length: 10 }, () => point));
    expect(first.status).toBe(202);

    const second = await request(app)
      .post('/ingest/positions')
      .set('X-Device-Key', VALID_KEY)
      .send([point]);

    expect(second.status).toBe(429);
    expect(second.headers['retry-after']).toBeDefined();
  });

  it('annonce le crédit restant', async () => {
    const response = await request(build({ burst: 100 }))
      .post('/ingest/positions')
      .set('X-Device-Key', VALID_KEY)
      .send(Array.from({ length: 40 }, () => point));

    expect(response.headers['x-ratelimit-remaining']).toBe('60');
  });

  it('refuse en 413 un lot plus gros que la réserve', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    const response = await request(build({ burst: 5 }))
      .post('/ingest/positions')
      .set('X-Device-Key', VALID_KEY)
      .send(Array.from({ length: 6 }, () => point));

    expect(response.status).toBe(413);
  });
});
