// Regroupement et diffusion des positions (TASKS.md 4.3).
//
// Le flux se teste sans socket et sans base : ce qui est vérifié, ce sont les
// rooms visées et le contenu des lots — c'est-à-dire tout ce que la diffusion
// décide. Le transport, lui, est éprouvé sur de vrais sockets
// (`realtime-server.test.ts`) et l'écoute du canal contre un vrai PostgreSQL
// (`realtime.db.test.ts`).

import { GLOBAL_ROOM, unitRoom } from '@sentinel/shared';
import type { PositionBatch, PositionUpdate } from '@sentinel/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createPositionFeed } from '../src/realtime/position-feed';
import type { PositionFeed } from '../src/realtime/position-feed';
import type { VehicleDirectory } from '../src/realtime/directory';
import { NIAMEY_VEHICLE, TILLABERI_VEHICLE, UNKNOWN_ID } from './helpers/fixtures';
import { NIA, TIL } from './helpers/units';

const AT = '2026-08-12T10:00:00.000Z';

/** Ce qui est parti : les rooms visées et le lot. */
type Sent = { rooms: string[]; batch: PositionBatch };

/** Annuaire en mémoire : la table des affectations, sans base ni cache. */
function directoryOf(entries: Record<string, string>): VehicleDirectory {
  return {
    unitOf(vehicleIds: readonly string[]): Promise<Map<string, string>> {
      const found = new Map<string, string>();

      for (const vehicleId of vehicleIds) {
        const unitId = entries[vehicleId];
        if (unitId !== undefined) found.set(vehicleId, unitId);
      }

      return Promise.resolve(found);
    },
    reset(): void {},
  };
}

const DIRECTORY = directoryOf({
  [NIAMEY_VEHICLE.id]: NIA,
  [TILLABERI_VEHICLE.id]: TIL,
});

function position(vehicleId: string, deviceTime: string, lat = 13.5): PositionUpdate {
  return {
    vehicleId,
    lat,
    lon: 2.1,
    speedKmh: 40,
    headingDeg: 90,
    deviceTime,
    serverTime: AT,
  };
}

let sent: Sent[];
let feed: PositionFeed;

beforeEach(() => {
  sent = [];
  feed = createPositionFeed({
    directory: DIRECTORY,
    emit: (rooms, batch) => sent.push({ rooms, batch }),
    now: () => new Date(AT),
  });
});

afterEach(() => {
  feed.stop();
});

describe('regroupement', () => {
  it("n'émet rien quand rien n'est arrivé", async () => {
    await feed.flush();

    expect(sent).toEqual([]);
  });

  it('réunit dans un seul lot les véhicules d’une même unité', async () => {
    feed.accept(position(NIAMEY_VEHICLE.id, '2026-08-12T09:59:58.000Z'));
    feed.accept(position(TILLABERI_VEHICLE.id, '2026-08-12T09:59:59.000Z'));

    await feed.flush();

    // Deux unités, deux lots : chacun ne part que vers ses destinataires.
    expect(sent).toHaveLength(2);

    const niamey = sent.find((entry) => entry.rooms.includes(unitRoom(NIA)));
    expect(niamey?.batch.positions).toHaveLength(1);
    expect(niamey?.batch.positions[0]?.vehicleId).toBe(NIAMEY_VEHICLE.id);
  });

  it('vise la room de l’unité et la room globale', async () => {
    feed.accept(position(NIAMEY_VEHICLE.id, '2026-08-12T09:59:58.000Z'));

    await feed.flush();

    expect(sent[0]?.rooms).toEqual([GLOBAL_ROOM, unitRoom(NIA)]);
  });

  it('date le lot de son instant d’émission', async () => {
    feed.accept(position(NIAMEY_VEHICLE.id, '2026-08-12T09:59:58.000Z'));

    await feed.flush();

    expect(sent[0]?.batch.at).toBe(AT);
  });

  /**
   * Un marqueur n'occupe qu'un endroit : deux positions du même véhicule dans
   * la même période ne s'additionnent pas, la plus récente remplace l'autre.
   */
  it('ne garde qu’une position par véhicule et par lot', async () => {
    feed.accept(position(NIAMEY_VEHICLE.id, '2026-08-12T09:59:58.000Z', 13.5));
    feed.accept(position(NIAMEY_VEHICLE.id, '2026-08-12T09:59:59.000Z', 13.6));

    await feed.flush();

    expect(sent).toHaveLength(1);
    expect(sent[0]?.batch.positions).toHaveLength(1);
    expect(sent[0]?.batch.positions[0]?.lat).toBe(13.6);
  });

  /**
   * Une position dont on ignore l'unité n'a pas de destinataire. La diffuser à
   * `global` la montrerait à des postes qui n'y ont peut-être pas droit.
   */
  it('écarte la position d’un véhicule inconnu', async () => {
    feed.accept(position(UNKNOWN_ID, '2026-08-12T09:59:58.000Z'));

    await feed.flush();

    expect(sent).toEqual([]);
  });
});

describe('trames en retard', () => {
  /**
   * Le scénario `rafale-differee` : un terminal renvoie d'un
   * coup trente minutes de points accumulés, hors ordre. Le marqueur ne doit
   * pas reculer — les points antérieurs sont en base et apparaîtront dans la
   * trace, pas sur la carte temps réel.
   */
  it('n’émet pas une position antérieure à la dernière diffusée', async () => {
    feed.accept(position(NIAMEY_VEHICLE.id, '2026-08-12T10:00:00.000Z', 13.9));
    await feed.flush();

    feed.accept(position(NIAMEY_VEHICLE.id, '2026-08-12T09:30:00.000Z', 13.1));
    await feed.flush();

    expect(sent).toHaveLength(1);
    expect(sent[0]?.batch.positions[0]?.lat).toBe(13.9);
  });

  it('accepte la suivante dès qu’elle repasse devant', async () => {
    feed.accept(position(NIAMEY_VEHICLE.id, '2026-08-12T10:00:00.000Z'));
    await feed.flush();

    feed.accept(position(NIAMEY_VEHICLE.id, '2026-08-12T10:00:10.000Z', 14));
    await feed.flush();

    expect(sent).toHaveLength(2);
    expect(sent[1]?.batch.positions[0]?.lat).toBe(14);
  });

  it('ignore une position dont l’horodatage est illisible', async () => {
    feed.accept(position(NIAMEY_VEHICLE.id, 'pas une date'));

    await feed.flush();

    expect(sent).toEqual([]);
  });
});

describe('cadence', () => {
  it('émet toutes les 500 ms, une seule fois par période', async () => {
    vi.useFakeTimers();

    try {
      feed.start();
      feed.accept(position(NIAMEY_VEHICLE.id, '2026-08-12T09:59:58.000Z'));

      await vi.advanceTimersByTimeAsync(499);
      expect(sent).toHaveLength(0);

      await vi.advanceTimersByTimeAsync(1);
      expect(sent).toHaveLength(1);

      // Période suivante sans nouvelle position : rien ne part. Une flotte
      // immobile ne réveille pas vingt postes deux fois par seconde.
      await vi.advanceTimersByTimeAsync(500);
      expect(sent).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('diffusions concurrentes', () => {
  /**
   * La résolution des unités est asynchrone. Une position arrivée pendant ce
   * temps appartient au lot suivant : la compter dans celui en cours la ferait
   * diffuser deux fois.
   */
  it('range dans le lot suivant ce qui arrive pendant la résolution', async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const slow: VehicleDirectory = {
      async unitOf(vehicleIds: readonly string[]): Promise<Map<string, string>> {
        await gate;
        return DIRECTORY.unitOf(vehicleIds);
      },
      reset(): void {},
    };

    const slowFeed = createPositionFeed({
      directory: slow,
      emit: (rooms, batch) => sent.push({ rooms, batch }),
      now: () => new Date(AT),
    });

    slowFeed.accept(position(NIAMEY_VEHICLE.id, '2026-08-12T09:59:58.000Z', 13.1));
    const first = slowFeed.flush();

    // Laisse la diffusion démarrer et prendre son instantané : c'est
    // *pendant* la résolution des unités que la position suivante doit
    // arriver, sinon le cas éprouvé n'est plus le bon.
    await new Promise((resolve) => setTimeout(resolve, 0));
    slowFeed.accept(position(NIAMEY_VEHICLE.id, '2026-08-12T09:59:59.000Z', 13.2));

    release?.();
    await first;

    expect(sent).toHaveLength(1);
    expect(sent[0]?.batch.positions[0]?.lat).toBe(13.1);

    await slowFeed.flush();

    expect(sent).toHaveLength(2);
    expect(sent[1]?.batch.positions[0]?.lat).toBe(13.2);
  });

  it('signale une panne de diffusion sans rompre la file', async () => {
    const failures: Error[] = [];

    const broken = createPositionFeed({
      directory: {
        unitOf: () => Promise.reject(new Error('base injoignable')),
        reset(): void {},
      },
      emit: (rooms, batch) => sent.push({ rooms, batch }),
      onError: (error) => failures.push(error),
      now: () => new Date(AT),
    });

    broken.accept(position(NIAMEY_VEHICLE.id, '2026-08-12T09:59:58.000Z'));
    await broken.flush();

    expect(failures.map((error) => error.message)).toEqual(['base injoignable']);
    expect(sent).toEqual([]);

    // La file reste utilisable : la panne n'a pas laissé la promesse rejetée
    // derrière elle.
    await broken.flush();
    expect(failures).toHaveLength(1);
  });
});
