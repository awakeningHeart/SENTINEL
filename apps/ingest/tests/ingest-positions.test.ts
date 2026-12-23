import { createPositionFrameSchema } from '@sentinel/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createPositionIngestor } from '../src/positions/ingest-positions';
import type { RejectedFrame, StorablePosition } from '../src/positions/repository';

const NOW = new Date('2026-08-10T12:00:00.000Z');
const DEVICE = { id: '3f1c0a9e-6b2d-4f8a-9c31-2a7d5e4b1c88', keyPrefix: 'J3xHdGgA' };

let stored: StorablePosition[];
let deadLetters: RejectedFrame[];

/**
 * Écriture simulée : elle reproduit la seule règle du dépôt qui compte ici,
 * l'unicité de `(device_id, device_time)`.
 */
function build() {
  const seen = new Set<string>();

  return createPositionIngestor({
    frameSchema: createPositionFrameSchema({ now: () => NOW }),
    storePositions: (positions) => {
      let inserted = 0;
      for (const position of positions) {
        const key = `${position.deviceId}:${position.deviceTime.toISOString()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        stored.push(position);
        inserted += 1;
      }

      return Promise.resolve({ stored: inserted, duplicates: positions.length - inserted });
    },
    recordDeadLetters: (frames) => {
      deadLetters.push(...frames);
      return Promise.resolve();
    },
  });
}

function frame(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { deviceTime: '2026-08-10T11:59:30.000Z', lat: 13.51, lon: 2.11, ...overrides };
}

beforeEach(() => {
  stored = [];
  deadLetters = [];
});

describe('trame et lot', () => {
  it('accepte une trame seule comme un lot', async () => {
    const ingest = build();

    await expect(ingest(frame(), DEVICE)).resolves.toMatchObject({ received: 1, stored: 1 });
    await expect(
      ingest([frame({ deviceTime: '2026-08-10T11:58:00.000Z' })], DEVICE),
    ).resolves.toMatchObject({ received: 1, stored: 1 });
  });

  it('écrit un lot différé remonté hors ordre', async () => {
    const ingest = build();
    const batch = [
      frame({ deviceTime: '2026-08-10T11:40:00.000Z' }),
      frame({ deviceTime: '2026-08-10T11:20:00.000Z' }),
      frame({ deviceTime: '2026-08-10T11:30:00.000Z' }),
    ];

    await expect(ingest(batch, DEVICE)).resolves.toMatchObject({ received: 3, stored: 3 });
    expect(stored).toHaveLength(3);
  });

  /**
   * Le rattachement au véhicule est dérivé en base, par le trigger
   * `positions_resolve_vehicle` : ce service n'a ni le droit de lire les
   * affectations, ni celui de désigner un véhicule (SECURITY.md §2).
   */
  it('écrit le terminal, et ne prétend rattacher aucun véhicule', async () => {
    await build()(frame(), DEVICE);

    expect(stored[0]).toMatchObject({ deviceId: DEVICE.id });
    expect(stored[0]).not.toHaveProperty('vehicleId');
  });
});

describe('idempotence', () => {
  it('ne crée pas de doublon quand un lot est rejoué', async () => {
    const ingest = build();
    const batch = [frame(), frame({ deviceTime: '2026-08-10T11:58:00.000Z' })];

    await expect(ingest(batch, DEVICE)).resolves.toMatchObject({ stored: 2, duplicates: 0 });
    await expect(ingest(batch, DEVICE)).resolves.toMatchObject({ stored: 0, duplicates: 2 });
    expect(stored).toHaveLength(2);
  });

  /** Un doublon n'est pas une erreur : la liaison a coupé pendant l'accusé. */
  it('ne range pas un doublon au rebut', async () => {
    const ingest = build();

    await ingest(frame(), DEVICE);
    await ingest(frame(), DEVICE);

    expect(deadLetters).toHaveLength(0);
  });
});

describe('trames refusées (PRD.md §2 F1)', () => {
  /** Le principe : jamais silencieusement perdue. */
  it('range une trame invalide au rebut, avec sa charge et son motif', async () => {
    const bad = frame({ lat: 91 });

    await expect(build()(bad, DEVICE)).resolves.toMatchObject({
      received: 1,
      stored: 0,
      rejected: 1,
    });
    expect(deadLetters[0]).toMatchObject({ rawPayload: bad, deviceKeyPrefix: DEVICE.keyPrefix });
    expect(deadLetters[0]?.reason).toContain('lat');
  });

  /**
   * Le cas qui décide de tout : refuser le lot entier pour un point aberrant
   * perdrait vingt-neuf positions bonnes.
   */
  it("n'écarte que la trame fautive, pas ses voisines", async () => {
    const batch = [
      frame({ deviceTime: '2026-08-10T11:40:00.000Z' }),
      frame({ deviceTime: '2026-08-10T11:41:00.000Z', speedKmh: 9_000 }),
      frame({ deviceTime: '2026-08-10T11:42:00.000Z' }),
    ];

    await expect(build()(batch, DEVICE)).resolves.toMatchObject({
      received: 3,
      stored: 2,
      rejected: 1,
    });
  });

  it.each([
    ['une trame trop ancienne', frame({ deviceTime: '2026-08-01T00:00:00.000Z' })],
    ['une trame dans le futur', frame({ deviceTime: '2026-08-10T13:00:00.000Z' })],
    ['une position nulle', frame({ lat: 0, lon: 0 })],
    ['un corps qui n’est pas une trame', 'bonjour'],
    ['un corps vide', {}],
  ])('range %s au rebut', async (_label, payload) => {
    await expect(build()(payload, DEVICE)).resolves.toMatchObject({ stored: 0, rejected: 1 });
    expect(deadLetters).toHaveLength(1);
  });

  /**
   * Le motif est lu par un opérateur ; la valeur fautive est déjà dans
   * `rawPayload`. La recopier ferait remonter des coordonnées là où le tableau
   * de bord santé n'en attend pas.
   */
  it('ne recopie pas la coordonnée fautive dans le motif', async () => {
    await build()(frame({ lat: 91.123456 }), DEVICE);

    expect(deadLetters[0]?.reason).not.toContain('91.123456');
  });

  it('borne la longueur du motif', async () => {
    const noisy = Object.fromEntries(
      Array.from({ length: 200 }, (_, index) => [`champ${index}`, index]),
    );

    await build()({ ...frame(), ...noisy }, DEVICE);

    expect(deadLetters[0]?.reason.length).toBeLessThanOrEqual(500);
  });
});

describe('identité du terminal', () => {
  /** La clé authentifiée fait foi, jamais le corps de la requête. */
  it('ignore un deviceId conforme et écrit celui de la clé', async () => {
    await build()(frame({ deviceId: DEVICE.id }), DEVICE);

    expect(stored[0]?.deviceId).toBe(DEVICE.id);
  });

  /**
   * Un terminal qui se réclame d'un autre identifiant écrirait l'historique
   * d'un autre véhicule. Erreur de configuration ou tentative délibérée, le
   * traitement est le même : refus et trace.
   */
  it("refuse une trame qui se réclame d'un autre terminal", async () => {
    await expect(
      build()(frame({ deviceId: '9a2b7c4d-1e5f-4a3b-8d6c-0f9e8d7c6b5a' }), DEVICE),
    ).resolves.toMatchObject({ stored: 0, rejected: 1 });

    expect(deadLetters[0]?.reason).toContain('DEVICE_MISMATCH');
    expect(stored).toHaveLength(0);
  });
});

describe('ordre des écritures', () => {
  /**
   * Les positions d'abord, le rebut ensuite : l'écriture idempotente passe en
   * premier, si bien qu'un lot rejoué après une panne converge au lieu de
   * dupliquer les rebuts.
   */
  it('écrit les positions avant le rebut', async () => {
    const order: string[] = [];
    const ingest = createPositionIngestor({
      frameSchema: createPositionFrameSchema({ now: () => NOW }),
      storePositions: vi.fn(() => {
        order.push('positions');
        return Promise.resolve({ stored: 1, duplicates: 0 });
      }),
      recordDeadLetters: vi.fn(() => {
        order.push('rebut');
        return Promise.resolve();
      }),
    });

    await ingest([frame(), frame({ lat: 91 })], DEVICE);

    expect(order).toEqual(['positions', 'rebut']);
  });
});
