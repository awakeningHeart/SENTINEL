// `GET /fleet/snapshot` contre un vrai PostgreSQL (TASKS.md 3.1).
//
// Ce que le faux dépôt ne peut pas établir : que le SQL filtre réellement par
// unité, que le `LEFT JOIN` garde les véhicules sans position, que `ST_X`/`ST_Y`
// rendent bien longitude et latitude dans cet ordre — une inversion donnerait
// des coordonnées plausibles et une flotte déplacée de plusieurs milliers de
// kilomètres — et que la cible de temps de réponse tient sur 200 véhicules.
//
// Prérequis : `pnpm db:up && pnpm db:deploy && pnpm db:seed`.

import { disconnectDb, getDb } from '@sentinel/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createFleetRepository } from '../src/modules/fleet/repository';
import { descendantUnitIds } from '../src/modules/scope/repository';
import { createUnitScopeResolver } from '../src/modules/scope/visible-units';
import type { UnitScope } from '../src/modules/scope/visible-units';

const db = getDb();
const repository = createFleetRepository();
const resolver = createUnitScopeResolver({ descendantUnitIds, ttlMs: 0 });

/** Cible de TASKS.md 3.1. */
const SNAPSHOT_BUDGET_MS = 200;

/** Nombre de véhicules sous lequel la mesure de temps ne prouverait rien. */
const FLEET_SIZE = 200;

/** Préfixe des véhicules créés ici : ils sont retirés en fin de fichier. */
const TEST_PREFIX = 'ZZZ-';

let CMD: string;
let NIA: string;
let TIL: string;

async function unitId(code: string): Promise<string> {
  const unit = await db.unit.findUnique({ where: { code }, select: { id: true } });
  if (!unit) throw new Error(`Seed absent (${code}) : lancer « pnpm db:seed ».`);

  return unit.id;
}

async function scopeOf(
  role: 'OPERATEUR' | 'COMMANDANT' | 'ADMIN',
  unit: string,
): Promise<UnitScope> {
  return resolver.visibleUnitIds({ role, unitId: unit });
}

beforeAll(async () => {
  CMD = await unitId('GN-CMD');
  NIA = await unitId('GN-NIA');
  TIL = await unitId('GN-TIL');
});

afterAll(async () => {
  // `vehicle_last_position` part en cascade avec le véhicule (c'est un cache).
  await db.vehicle.deleteMany({ where: { callSign: { startsWith: TEST_PREFIX } } });
  await disconnectDb();
});

describe('instantané sur les données du seed', () => {
  it('ne rend à un opérateur de Niamey que les véhicules de sa compagnie', async () => {
    const rows = await repository.snapshot(await scopeOf('OPERATEUR', NIA));

    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.unitId).toBe(NIA);
      expect(row.callSign.startsWith('NIA-')).toBe(true);
    }
  });

  it("n'expose aucun véhicule de Tillabéri à Niamey", async () => {
    const rows = await repository.snapshot(await scopeOf('OPERATEUR', NIA));

    expect(rows.some((row) => row.callSign.startsWith('TIL-'))).toBe(false);
  });

  it('rend au commandant du groupement les trois unités', async () => {
    const rows = await repository.snapshot(await scopeOf('COMMANDANT', CMD));
    const units = new Set(rows.map((row) => row.unitId));

    expect(units).toEqual(new Set([CMD, NIA, TIL]));
  });

  it("rend à l'administrateur toute la flotte", async () => {
    const all = await repository.snapshot(await scopeOf('ADMIN', NIA));
    const total = await db.vehicle.count();

    expect(all.length).toBe(total);
  });

  /**
   * Le seed n'écrit aucune position : les douze véhicules doivent tout de même
   * apparaître, dernière position nulle. C'est le cas que ferait disparaître un
   * `JOIN` — et il vaut aussi pour un véhicule neuf mis en service ce matin.
   */
  it('garde les véhicules dont aucune position n’est connue', async () => {
    const rows = await repository.snapshot(await scopeOf('ADMIN', NIA));
    const orphans = rows.filter((row) => row.deviceTime === null);

    expect(orphans.length).toBeGreaterThan(0);
    for (const row of orphans) {
      expect(row.lat).toBeNull();
      expect(row.lon).toBeNull();
      expect(row.serverTime).toBeNull();
    }
  });
});

describe('lecture de la colonne géographique', () => {
  it('rend la latitude et la longitude dans le bon ordre', async () => {
    const vehicle = await db.vehicle.findFirstOrThrow({
      where: { unitId: NIA },
      select: { id: true },
    });

    // Niamey : 13.51 N, 2.11 E. Une inversion `ST_X`/`ST_Y` donnerait
    // (2.11 N, 13.51 E) — plausible en apparence, à 1 300 km de là.
    await db.$executeRaw`
      INSERT INTO vehicle_last_position (
        vehicle_id, device_id, device_time, server_time, geom, speed_kmh, heading_deg, battery_pct, ignition
      ) VALUES (
        ${vehicle.id}::uuid,
        ${vehicle.id}::uuid,
        now(), now(),
        ST_SetSRID(ST_MakePoint(2.11, 13.51), 4326)::geography,
        42.5, 270, 88, true
      )
      ON CONFLICT (vehicle_id) DO UPDATE SET
        geom = EXCLUDED.geom, device_time = EXCLUDED.device_time,
        server_time = EXCLUDED.server_time, speed_kmh = EXCLUDED.speed_kmh,
        heading_deg = EXCLUDED.heading_deg, battery_pct = EXCLUDED.battery_pct,
        ignition = EXCLUDED.ignition`;

    try {
      const rows = await repository.snapshot(await scopeOf('OPERATEUR', NIA));
      const row = rows.find((candidate) => candidate.vehicleId === vehicle.id);

      expect(row?.lat).toBeCloseTo(13.51, 6);
      expect(row?.lon).toBeCloseTo(2.11, 6);
      expect(row?.speedKmh).toBeCloseTo(42.5, 3);
      expect(row?.headingDeg).toBe(270);
      expect(row?.batteryPct).toBe(88);
      expect(row?.ignition).toBe(true);
    } finally {
      await db.vehicleLastPosition.delete({ where: { vehicleId: vehicle.id } });
    }
  });
});

/**
 * La cible de TASKS.md 3.1 : moins de 200 ms sur 200 véhicules.
 *
 * Mesurée sur la médiane de cinq exécutions et non sur la première : celle-ci
 * paie l'ouverture de connexion et la planification de la requête, ce qui
 * mesurerait le démarrage du pool plutôt que le snapshot. La médiane écarte
 * aussi le sursaut d'un ramasse-miettes ou d'un `autovacuum` passant par là —
 * un seuil de performance qui échoue une fois sur dix finit par être ignoré,
 * puis retiré.
 */
describe('tenue en charge', () => {
  beforeAll(async () => {
    const existing = await db.vehicle.count();
    const missing = Math.max(0, FLEET_SIZE - existing);

    for (let index = 0; index < missing; index += 1) {
      const callSign = `${TEST_PREFIX}${String(index).padStart(4, '0')}`;
      const unit = index % 2 === 0 ? NIA : TIL;

      const vehicle = await db.vehicle.create({
        data: { callSign, type: 'LEGER', unitId: unit },
        select: { id: true },
      });

      // Une dernière position pour chacun : un snapshot mesuré sur des
      // véhicules sans position ne toucherait jamais la table jointe.
      await db.$executeRaw`
        INSERT INTO vehicle_last_position (
          vehicle_id, device_id, device_time, server_time, geom, speed_kmh, heading_deg, battery_pct, ignition
        ) VALUES (
          ${vehicle.id}::uuid, ${vehicle.id}::uuid, now(), now(),
          ST_SetSRID(ST_MakePoint(${2 + index / 1_000}, ${13.5 + index / 1_000}), 4326)::geography,
          50, 90, 75, true
        )`;
    }

    await db.$executeRaw`ANALYZE vehicles`;
    await db.$executeRaw`ANALYZE vehicle_last_position`;
  }, 120_000);

  it(`rend ${FLEET_SIZE} véhicules sous ${SNAPSHOT_BUDGET_MS} ms`, async () => {
    const scope = await scopeOf('ADMIN', CMD);

    // Échauffement, hors mesure.
    const warmup = await repository.snapshot(scope);
    expect(warmup.length).toBeGreaterThanOrEqual(FLEET_SIZE);

    const durations: number[] = [];
    for (let run = 0; run < 5; run += 1) {
      const started = performance.now();
      await repository.snapshot(scope);
      durations.push(performance.now() - started);
    }

    const median = durations.sort((left, right) => left - right)[2] ?? Number.POSITIVE_INFINITY;
    expect(median).toBeLessThan(SNAPSHOT_BUDGET_MS);
  });
});
