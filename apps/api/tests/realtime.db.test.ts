// Chaîne temps réel contre un vrai PostgreSQL (TASKS.md 4.3 et 4.4).
//
// Ce que les faux ne peuvent pas prouver, et qui est pourtant tout le pari
// d'ARCHITECTURE.md §2 : qu'une ligne écrite dans `positions` ressorte d'elle-
// même sur le canal `position_new`, avec la bonne charge, sans qu'aucun appel
// HTTP ne relie l'ingestion à l'API.
//
// Quatre chaînons y sont vérifiés bout à bout :
//
//   - le trigger publie, et publie **les deux horodatages** (migration
//     `20260814090000`) ;
//   - une trame rejouée ne publie rien — `ON CONFLICT DO NOTHING` n'insère
// aucune ligne, donc le marqueur ne bouge pas ;
//   - l'annuaire retrouve l'unité du véhicule et le lot part vers ses rooms ;
//   - le rattrapage lit `vehicle_last_position` en filtrant par portée, en SQL.
//
// Prérequis : `pnpm db:up && pnpm db:deploy && pnpm db:seed`.

import { disconnectDb, getDb } from '@sentinel/db';
import type { PositionBatch, PositionUpdate } from '@sentinel/shared';
import { GLOBAL_ROOM, unitRoom } from '@sentinel/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createVehicleDirectory } from '../src/realtime/directory';
import { createPositionListener } from '../src/realtime/listener';
import type { PositionListener } from '../src/realtime/listener';
import { createPositionFeed } from '../src/realtime/position-feed';
import { createRealtimeRepository } from '../src/realtime/repository';
import { descendantUnitIds } from '../src/modules/scope/repository';
import { createUnitScopeResolver } from '../src/modules/scope/visible-units';
import type { UnitScope } from '../src/modules/scope/visible-units';

const db = getDb();
const repository = createRealtimeRepository();
const resolver = createUnitScopeResolver({ descendantUnitIds, ttlMs: 0 });

const CALL_SIGN = 'ZZR-01';
const DEVICE = 'eeeeeeee-0004-4000-8000-000000000004';

/** Base de temps, dans le passé proche pour rester dans une partition ouverte. */
const T0 = new Date('2026-08-12T07:00:00.000Z');
const minute = (index: number): Date => new Date(T0.getTime() + index * 60_000);

let vehicleId: string;
let NIA: string;
let TIL: string;
let listener: PositionListener;

/** Positions reçues sur le canal, dans l'ordre d'arrivée. */
const received: PositionUpdate[] = [];
const failures: Error[] = [];

async function insert(point: {
  at: Date;
  lat: number;
  lon: number;
  speedKmh: number;
}): Promise<void> {
  await db.$executeRaw`
    INSERT INTO positions (
      device_id, device_time, server_time, geom, speed_kmh, heading_deg, battery_pct, ignition, seq
    ) VALUES (
      ${DEVICE}::uuid,
      ${point.at}::timestamptz,
      ${point.at}::timestamptz,
      ST_SetSRID(ST_MakePoint(${point.lon}, ${point.lat}), 4326)::geography,
      ${point.speedKmh}::real, 90, 80, true, 1
    )
    ON CONFLICT (device_id, device_time) DO NOTHING`;
}

/**
 * Attend qu'une notification arrive, ou échoue.
 *
 * Le délai est généreux : une notification traverse un `COMMIT`, une socket
 * PostgreSQL et une boucle d'événements. Ce n'est pas une mesure de
 * performance — celle-ci est faite par l'outil de charge (`tools/loadtest`).
 */
async function waitForNotification(count: number, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (received.length < count) {
    if (Date.now() > deadline) {
      throw new Error(`aucune notification reçue en ${timeoutMs} ms (${failures.length} erreurs)`);
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function clearPositions(): Promise<void> {
  await db.$executeRaw`DELETE FROM positions WHERE device_id = ${DEVICE}::uuid`;
}

beforeAll(async () => {
  const [nia, til] = await Promise.all([
    db.unit.findUnique({ where: { code: 'GN-NIA' }, select: { id: true } }),
    db.unit.findUnique({ where: { code: 'GN-TIL' }, select: { id: true } }),
  ]);

  if (!nia || !til) throw new Error('Seed absent : lancer « pnpm db:seed ».');
  NIA = nia.id;
  TIL = til.id;

  const vehicle = await db.vehicle.upsert({
    where: { callSign: CALL_SIGN },
    create: { callSign: CALL_SIGN, type: 'LEGER', unitId: NIA },
    update: { unitId: NIA },
    select: { id: true },
  });

  vehicleId = vehicle.id;

  await db.device.upsert({
    where: { id: DEVICE },
    create: {
      id: DEVICE,
      serial: 'ZZ-SERIAL-R',
      keyHash: 'sans objet : ce test n’authentifie aucun terminal',
      keyPrefix: 'ZZTESTRR',
    },
    update: {},
  });

  await db.deviceAssignment.deleteMany({ where: { vehicleId } });
  await db.deviceAssignment.create({
    data: { deviceId: DEVICE, vehicleId, startedAt: minute(-60) },
  });

  await db.$executeRaw`SELECT "partitions"."ensure_positions_month"(${T0}::timestamptz)`;
  await clearPositions();

  const connectionString = process.env['DATABASE_URL'];
  if (connectionString === undefined) throw new Error('DATABASE_URL absente');

  listener = createPositionListener({
    connectionString,
    onPosition: (position) => received.push(position),
    onError: (error) => failures.push(error),
  });

  await listener.start();
});

afterAll(async () => {
  await listener.stop();
  await clearPositions();
  await db.deviceAssignment.deleteMany({ where: { vehicleId } });
  await db.vehicle.deleteMany({ where: { callSign: CALL_SIGN } });
  await db.device.deleteMany({ where: { id: DEVICE } });
  await disconnectDb();
});

describe('publication sur le canal', () => {
  it('remonte une position insérée, avec ses deux horodatages', async () => {
    await insert({ at: minute(0), lat: 13.51, lon: 2.11, speedKmh: 42 });
    await waitForNotification(1);

    const position = received[0];

    expect(position?.vehicleId).toBe(vehicleId);
    expect(position?.lat).toBeCloseTo(13.51, 5);
    expect(position?.lon).toBeCloseTo(2.11, 5);
    expect(position?.speedKmh).toBeCloseTo(42, 1);
    expect(position?.deviceTime).toBe(minute(0).toISOString());
    // Le champ ajouté par la migration `20260814090000` : sans lui, le client
    // ne peut pas distinguer un lot différé d'un véhicule immobile.
    expect(position?.serverTime).toBe(minute(0).toISOString());
    expect(failures).toEqual([]);
  });

  /**
   * L'idempotence de l'ingestion vue depuis le temps réel :
   * une trame rejouée n'insère aucune ligne, donc ne publie rien, donc ne fait
   * pas bouger un marqueur.
   */
  it('ne publie rien pour une trame rejouée', async () => {
    const before = received.length;

    await insert({ at: minute(0), lat: 13.51, lon: 2.11, speedKmh: 42 });
    await new Promise((resolve) => setTimeout(resolve, 500));

    expect(received).toHaveLength(before);
  });

  it('publie chaque nouvelle position, dans l’ordre d’insertion', async () => {
    const before = received.length;

    await insert({ at: minute(1), lat: 13.52, lon: 2.12, speedKmh: 50 });
    await insert({ at: minute(2), lat: 13.53, lon: 2.13, speedKmh: 55 });
    await waitForNotification(before + 2);

    expect(received.slice(before).map((position) => position.deviceTime)).toEqual([
      minute(1).toISOString(),
      minute(2).toISOString(),
    ]);
  });
});

describe('de la notification au lot diffusé', () => {
  it('adresse le lot à l’unité du véhicule, résolue en base', async () => {
    const sent: { rooms: string[]; batch: PositionBatch }[] = [];

    const feed = createPositionFeed({
      directory: createVehicleDirectory({ repository }),
      emit: (rooms, batch) => sent.push({ rooms, batch }),
    });

    const before = received.length;
    await insert({ at: minute(3), lat: 13.54, lon: 2.14, speedKmh: 60 });
    await waitForNotification(before + 1);

    for (const position of received.slice(before)) feed.accept(position);
    await feed.flush();

    expect(sent).toHaveLength(1);
    expect(sent[0]?.rooms).toEqual([GLOBAL_ROOM, unitRoom(NIA)]);
    expect(sent[0]?.batch.positions[0]?.vehicleId).toBe(vehicleId);
  });
});

describe('rattrapage sur la base', () => {
  async function scopeOf(role: 'OPERATEUR' | 'ADMIN', unit: string): Promise<UnitScope> {
    return resolver.visibleUnitIds({ role, unitId: unit });
  }

  it('rend la dernière position d’un véhicule visible', async () => {
    const rows = await repository.positionsSince(
      await scopeOf('OPERATEUR', NIA),
      new Date(T0.getTime() - 60_000),
    );

    const row = rows.find((candidate) => candidate.vehicleId === vehicleId);

    expect(row).toBeDefined();
    // La dernière écrite, pas la première : c'est le cache de dernière position
    // qui répond, tenu à jour par son trigger.
    expect(row?.deviceTime.toISOString()).toBe(minute(3).toISOString());
  });

  it('n’expose rien à un opérateur d’une autre unité', async () => {
    const rows = await repository.positionsSince(
      await scopeOf('OPERATEUR', TIL),
      new Date(T0.getTime() - 60_000),
    );

    expect(rows.some((row) => row.vehicleId === vehicleId)).toBe(false);
  });

  it('ne rend rien pour une borne postérieure à la dernière réception', async () => {
    const rows = await repository.positionsSince(
      await scopeOf('ADMIN', NIA),
      new Date(Date.now() + 60_000),
    );

    expect(rows).toEqual([]);
  });

  it('ne rend rien à une portée vide', async () => {
    const rows = await repository.positionsSince(
      { all: false, unitIds: [] },
      new Date(T0.getTime() - 60_000),
    );

    expect(rows).toEqual([]);
  });
});
