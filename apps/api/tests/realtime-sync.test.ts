// Rattrapage après reconnexion (TASKS.md 4.4).
//
// Le critère de sortie de la phase 4 tient dans une phrase : « couper puis
// rétablir le réseau d'un client ne laisse aucun trou ». C'est ce que ces cas
// vérifient sur la décision — la borne, le plafond, la portée — pendant que
// `realtime-server.test.ts` vérifie l'aller-retour sur de vrais sockets.

import { SYNC_MAX_WINDOW_MS } from '@sentinel/shared';
import { describe, expect, it } from 'vitest';

import { createSyncHandler } from '../src/realtime/sync';
import type { UnitScope } from '../src/modules/scope/visible-units';
import { createFakeRealtimeRepository } from './helpers/fake-repositories';
import type { FakeLastPosition } from './helpers/fake-repositories';
import { NIAMEY_VEHICLE, NOW, TILLABERI_VEHICLE } from './helpers/fixtures';
import { CMD, NIA, TIL } from './helpers/units';

const AT = new Date(NOW);

/** Instant relatif à l'horloge des tests, en minutes. */
const minutesAgo = (minutes: number): string =>
  new Date(AT.getTime() - minutes * 60_000).toISOString();

const POSITIONS: FakeLastPosition[] = [
  {
    vehicleId: NIAMEY_VEHICLE.id,
    lat: 13.51,
    lon: 2.11,
    deviceTime: minutesAgo(1),
    serverTime: minutesAgo(1),
    speedKmh: 42,
    headingDeg: 270,
  },
  {
    vehicleId: TILLABERI_VEHICLE.id,
    lat: 14.21,
    lon: 1.45,
    deviceTime: minutesAgo(2),
    serverTime: minutesAgo(2),
  },
];

const SCOPE_NIA: UnitScope = { all: false, unitIds: [NIA] };
const SCOPE_CMD: UnitScope = { all: false, unitIds: [CMD, NIA, TIL] };

const handler = createSyncHandler({
  repository: createFakeRealtimeRepository(POSITIONS),
  now: () => AT,
});

describe('sync:request — demande recevable', () => {
  it('rend l’état des véhicules ayant bougé depuis la borne', async () => {
    const response = await handler(SCOPE_CMD, { since: minutesAgo(5) });

    expect(response.status).toBe('ok');
    expect(response.at).toBe(NOW);
    expect(response.positions.map((position) => position.vehicleId)).toEqual([
      TILLABERI_VEHICLE.id,
      NIAMEY_VEHICLE.id,
    ]);
  });

  it('rend les deux horodatages de chaque position', async () => {
    const response = await handler(SCOPE_NIA, { since: minutesAgo(5) });

    expect(response.positions[0]).toEqual({
      vehicleId: NIAMEY_VEHICLE.id,
      lat: 13.51,
      lon: 2.11,
      speedKmh: 42,
      headingDeg: 270,
      deviceTime: minutesAgo(1),
      serverTime: minutesAgo(1),
    });
  });

  it('ne rend rien quand rien n’a bougé depuis la borne', async () => {
    const response = await handler(SCOPE_CMD, { since: minutesAgo(0) });

    expect(response.status).toBe('ok');
    expect(response.positions).toEqual([]);
  });

  /**
   * L'horloge d'un poste peut avancer de quelques secondes. Refuser la demande
   * le priverait de rattrapage jusqu'à ce que quelqu'un règle sa pendule ; la
   * traiter comme « rien de neuf » est sans risque.
   */
  it('accepte une borne dans le futur, en ne rendant rien', async () => {
    const response = await handler(SCOPE_CMD, {
      since: new Date(AT.getTime() + 30_000).toISOString(),
    });

    expect(response.status).toBe('ok');
    expect(response.positions).toEqual([]);
  });
});

describe('sync:request — demande écartée', () => {
  it('refuse une borne trop ancienne et demande un rechargement complet', async () => {
    const since = new Date(AT.getTime() - SYNC_MAX_WINDOW_MS - 1_000).toISOString();

    const response = await handler(SCOPE_CMD, { since });

    expect(response.status).toBe('too-old');
    expect(response.since).toBe(since);
    expect(response.positions).toEqual([]);
  });

  it('accepte une borne juste sous le plafond', async () => {
    const since = new Date(AT.getTime() - SYNC_MAX_WINDOW_MS).toISOString();

    expect((await handler(SCOPE_CMD, { since })).status).toBe('ok');
  });

  it.each([
    ['une charge vide', {}],
    ['une date illisible', { since: 'hier' }],
    ['un champ inconnu', { since: minutesAgo(5), vehicleId: NIAMEY_VEHICLE.id }],
    ['une charge qui n’est pas un objet', 'depuis hier'],
    ['aucune charge', undefined],
  ])('écarte %s sans interroger la base', async (_label, payload) => {
    const response = await handler(SCOPE_CMD, payload);

    expect(response.status).toBe('invalid');
    expect(response.since).toBeNull();
    expect(response.positions).toEqual([]);
  });
});

describe('sync:request — cloisonnement', () => {
  /**
   * La portée est celle du socket, résolue au handshake : le message du client
   * ne porte aucun identifiant d'unité, et il n'y a donc rien à contourner.
   */
  it('ne rend à Niamey aucune position de Tillabéri', async () => {
    const response = await handler(SCOPE_NIA, { since: minutesAgo(30) });

    expect(response.positions.map((position) => position.vehicleId)).toEqual([NIAMEY_VEHICLE.id]);
  });

  it('ne rend rien à une portée vide', async () => {
    const response = await handler({ all: false, unitIds: [] }, { since: minutesAgo(30) });

    expect(response.positions).toEqual([]);
  });
});
