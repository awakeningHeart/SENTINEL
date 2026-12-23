// Écriture des messages de terminal contre un vrai PostgreSQL (TASKS.md 3.6).
//
// Trois propriétés que seule la base peut établir :
//
//   - le trigger `messages_resolve_vehicle` rattache le message au véhicule qui
//     portait le terminal **à l'heure du message**, et non à celui qui le porte
//     aujourd'hui ;
//   - la contrainte `(device_id, device_time)` rend l'écriture idempotente : un
//     terminal qui vide sa file locale après une coupure ne fait pas apparaître
//     trois fois la même demande de renfort ;
//   - la position d'émission se relit en latitude/longitude, dans cet ordre.
//
// Prérequis : `pnpm db:up && pnpm db:deploy && pnpm db:seed`.

import { disconnectDb, getDb } from '@sentinel/db';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { storeMessage } from '../src/messages/repository';

const db = getDb();

const DEVICE = 'ffffffff-0001-4000-8000-000000000001';
const CALL_SIGN_A = 'ZZM-01';
const CALL_SIGN_B = 'ZZM-02';

/** Le terminal passe du véhicule A au véhicule B à cet instant. */
const HANDOVER = new Date('2026-08-12T08:00:00.000Z');
const BEFORE = new Date('2026-08-12T07:00:00.000Z');
const AFTER = new Date('2026-08-12T09:00:00.000Z');

let vehicleA: string;
let vehicleB: string;

async function clear(): Promise<void> {
  await db.message.deleteMany({ where: { deviceId: DEVICE } });
}

beforeAll(async () => {
  const unit = await db.unit.findUnique({ where: { code: 'GN-NIA' }, select: { id: true } });
  if (!unit) throw new Error('Seed absent : lancer « pnpm db:seed ».');

  const a = await db.vehicle.upsert({
    where: { callSign: CALL_SIGN_A },
    create: { callSign: CALL_SIGN_A, type: 'LEGER', unitId: unit.id },
    update: {},
    select: { id: true },
  });
  const b = await db.vehicle.upsert({
    where: { callSign: CALL_SIGN_B },
    create: { callSign: CALL_SIGN_B, type: 'LEGER', unitId: unit.id },
    update: {},
    select: { id: true },
  });

  vehicleA = a.id;
  vehicleB = b.id;

  await db.device.upsert({
    where: { id: DEVICE },
    create: {
      id: DEVICE,
      serial: 'ZZ-MSG-SERIAL',
      keyHash: 'sans objet : ce test n’authentifie aucun terminal',
      keyPrefix: 'ZZMSG001',
    },
    update: {},
  });

  await db.deviceAssignment.deleteMany({ where: { deviceId: DEVICE } });
  await db.deviceAssignment.createMany({
    data: [
      { deviceId: DEVICE, vehicleId: vehicleA, startedAt: new Date(0), endedAt: HANDOVER },
      { deviceId: DEVICE, vehicleId: vehicleB, startedAt: HANDOVER },
    ],
  });

  await clear();
});

afterEach(clear);

afterAll(async () => {
  await db.deviceAssignment.deleteMany({ where: { deviceId: DEVICE } });
  await db.vehicle.deleteMany({ where: { callSign: { in: [CALL_SIGN_A, CALL_SIGN_B] } } });
  await db.device.deleteMany({ where: { id: DEVICE } });
  await disconnectDb();
});

const message = (deviceTime: Date) => ({
  deviceId: DEVICE,
  code: 'RENFORT' as const,
  body: null,
  deviceTime,
  serverTime: new Date(),
  lat: 13.51,
  lon: 2.11,
});

describe('rattachement au véhicule', () => {
  it('rattache le message au véhicule qui portait le terminal à cette heure-là', async () => {
    await storeMessage(message(BEFORE));
    await storeMessage(message(AFTER));

    const rows = await db.message.findMany({
      where: { deviceId: DEVICE },
      orderBy: { deviceTime: 'asc' },
      select: { deviceTime: true, vehicleId: true, direction: true, status: true },
    });

    // Un message accumulé hors ligne avant la bascule appartient au véhicule
    // d'alors, pas à celui d'aujourd'hui.
    expect(rows[0]?.vehicleId).toBe(vehicleA);
    expect(rows[1]?.vehicleId).toBe(vehicleB);
    expect(rows[0]?.direction).toBe('VEHICULE_VERS_PC');
    expect(rows[0]?.status).toBe('ENVOYE');
  });

  /**
   * Un terminal sans affectation à cette date : le message est écrit sans
   * véhicule. Il n'est pas perdu — il n'apparaît simplement dans aucun fil tant
   * que l'affectation n'a pas été corrigée.
   */
  it('écrit tout de même un message sans affectation', async () => {
    const orphan = new Date('2020-01-01T00:00:00.000Z');
    // Antérieur à la première affectation (`startedAt` à l'époque Unix) : aucune
    // ne le couvre.
    await db.deviceAssignment.updateMany({
      where: { deviceId: DEVICE, vehicleId: vehicleA },
      data: { startedAt: BEFORE },
    });

    try {
      const result = await storeMessage(message(orphan));

      expect(result.stored).toBe(1);
      const row = await db.message.findFirst({ where: { deviceId: DEVICE, deviceTime: orphan } });
      expect(row?.vehicleId).toBeNull();
    } finally {
      await db.deviceAssignment.updateMany({
        where: { deviceId: DEVICE, vehicleId: vehicleA },
        data: { startedAt: new Date(0) },
      });
    }
  });
});

describe('idempotence', () => {
  it('écarte un rejeu sans créer de doublon', async () => {
    const first = await storeMessage(message(BEFORE));
    const second = await storeMessage(message(BEFORE));

    expect(first).toEqual({ stored: 1, duplicates: 0 });
    expect(second).toEqual({ stored: 0, duplicates: 1 });
    expect(await db.message.count({ where: { deviceId: DEVICE } })).toBe(1);
  });

  it('distingue deux messages émis à des instants différents', async () => {
    await storeMessage(message(BEFORE));
    await storeMessage(message(new Date(BEFORE.getTime() + 1_000)));

    expect(await db.message.count({ where: { deviceId: DEVICE } })).toBe(2);
  });

  /**
   * Les messages du poste de commandement n'ont pas de terminal : les valeurs
   * nulles étant distinctes pour un index unique PostgreSQL, ils échappent à la
   * contrainte — deux ordres identiques envoyés à la même seconde restent deux
   * ordres.
   */
  it('ne contraint pas les messages sans terminal', async () => {
    const sender = await db.user.findFirstOrThrow({ where: { username: 'commandant' } });
    const sentAt = new Date('2026-08-12T09:30:00.000Z');

    const created = await Promise.all(
      [1, 2].map(() =>
        db.message.create({
          data: {
            code: 'MISSION_RECUE',
            direction: 'PC_VERS_VEHICULE',
            vehicleId: vehicleA,
            senderUserId: sender.id,
            deviceTime: sentAt,
          },
          select: { id: true },
        }),
      ),
    );

    try {
      expect(new Set(created.map((row) => row.id)).size).toBe(2);
    } finally {
      await db.message.deleteMany({ where: { id: { in: created.map((row) => row.id) } } });
    }
  });
});

describe('position d’émission', () => {
  it('relit la latitude et la longitude dans le bon ordre', async () => {
    await storeMessage(message(BEFORE));

    const rows = await db.$queryRaw<{ lat: number; lon: number }[]>`
      SELECT ST_Y(geom::geometry) AS lat, ST_X(geom::geometry) AS lon
      FROM messages WHERE device_id = ${DEVICE}::uuid`;

    expect(rows[0]?.lat).toBeCloseTo(13.51, 6);
    expect(rows[0]?.lon).toBeCloseTo(2.11, 6);
  });
});
