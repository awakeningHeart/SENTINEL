// Le dépôt de rétention contre un vrai PostgreSQL (TASKS.md 8.4).
//
// Ce qu'un faux dépôt ne peut pas prouver :
//
//   - `partitions.purge_positions_before` dépose bien une partition
//     entièrement antérieure au seuil, et n'efface **que** les lignes
//     antérieures dans celle qui le chevauche ;
//   - `ST_Length`/`ST_MakeLine` rendent une distance géodésique cohérente, et
//     la fenêtre glissante de `LAG()` compte la bonne durée « en mouvement » ;
//   - l'upsert réécrit la même ligne au lieu d'en dupliquer une.
//
// **Isolation du test de purge, à dessein.** La fonction opère sur *toutes*
// les partitions de `positions`, pas seulement celles d'un véhicule : un seuil
// mal choisi purgerait aussi les positions que le simulateur écrit en continu
// dans la base de développement partagée. Les cas qui dressent réellement une
// partition (`ensure_positions_month`, `purge_positions_before`) travaillent
// donc dans des mois de 2020 — des années avant toute donnée réelle de ce
// dépôt — où un seuil ne peut jamais atteindre une partition qui en contient.
//
// Prérequis : `pnpm db:up && pnpm db:deploy`.

import { randomUUID } from 'node:crypto';

import { disconnectDb, getDb } from '@sentinel/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createRetentionRepository } from '../src/modules/retention/repository';

const db = getDb();
const repository = createRetentionRepository();

const RUN = Math.random().toString(36).slice(2, 8).toUpperCase();

let unitId: string;
let vehicleId: string;
const deviceId = randomUUID();

async function ensureMonth(at: Date): Promise<void> {
  await db.$executeRaw`SELECT "partitions"."ensure_positions_month"(${at}::timestamptz)`;
}

async function insertPosition(at: Date, lon: number, lat: number, speedKmh: number): Promise<void> {
  await db.$executeRaw`
    INSERT INTO positions (
      device_id, device_time, server_time, geom, speed_kmh, heading_deg, battery_pct, ignition, seq
    ) VALUES (
      ${deviceId}::uuid, ${at}::timestamptz, ${at}::timestamptz,
      ST_SetSRID(ST_MakePoint(${lon}, ${lat}), 4326)::geography,
      ${speedKmh}::real, 90, 80, true, 1
    )
    ON CONFLICT (device_id, device_time) DO NOTHING`;
}

beforeAll(async () => {
  const unit = await db.unit.create({
    data: { code: `TST-RET-${RUN}`, name: `Unité rétention ${RUN}` },
  });
  unitId = unit.id;

  const vehicle = await db.vehicle.create({
    data: { callSign: `RET${RUN}`, type: 'LEGER', unitId },
  });
  vehicleId = vehicle.id;

  await db.device.create({
    data: {
      id: deviceId,
      serial: `RET-SERIAL-${RUN}`,
      keyHash: 'sans objet : ce test n’authentifie aucun terminal',
      keyPrefix: `RT${RUN}`.slice(0, 8),
    },
  });

  // Ouverte depuis 2019 : couvre aussi bien les positions synthétiques de
  // 2020 (agrégats, purge) que le trigger de rattachement qui les exige.
  await db.deviceAssignment.create({
    data: { deviceId, vehicleId, startedAt: new Date('2019-01-01T00:00:00Z') },
  });
});

afterAll(async () => {
  await db.$executeRaw`DELETE FROM positions WHERE device_id = ${deviceId}::uuid`;
  await db.vehicleDailyStat.deleteMany({ where: { vehicleId } });
  await db.deviceAssignment.deleteMany({ where: { deviceId } });
  await db.device.delete({ where: { id: deviceId } });
  await db.vehicle.delete({ where: { id: vehicleId } });
  await db.unit.delete({ where: { id: unitId } });

  // La partition de juin 2020 (« partition à cheval ») n'est jamais déposée
  // par la fonction testée — c'est précisément ce que ce fichier vérifie —
  // donc elle ne se nettoie pas toute seule comme celle de janvier.
  await db.$executeRawUnsafe('DROP TABLE IF EXISTS "partitions".positions_2020_06');

  await disconnectDb();
});

describe('agrégats quotidiens', () => {
  const day = new Date('2020-01-15T00:00:00.000Z');
  const at = (hour: number, minute: number): Date =>
    new Date(day.getTime() + hour * 3_600_000 + minute * 60_000);

  beforeAll(async () => {
    await ensureMonth(day);

    // Trois segments de 0,01° de longitude à 13,5° de latitude — environ
    // 1 080 m chacun (« un degré de longitude vaut environ 108 km » à cette
    // latitude, comme `positions.db.test.ts`). p3 est sous le seuil d'arrêt
    // (3 km/h) : son intervalle entrant ne doit pas compter comme « en
    // mouvement ».
    await insertPosition(at(0, 0), 2.0, 13.5, 60);
    await insertPosition(at(0, 5), 2.01, 13.5, 60);
    await insertPosition(at(0, 10), 2.02, 13.5, 1);
    await insertPosition(at(0, 15), 2.03, 13.5, 70);
  });

  it('calcule distance, vitesses et nombre de points', async () => {
    await repository.upsertDailyStats(
      new Date('2020-01-15T00:00:00Z'),
      new Date('2020-01-16T00:00:00Z'),
    );

    const row = await db.vehicleDailyStat.findUnique({
      where: { vehicleId_date: { vehicleId, date: day } },
    });

    expect(row).not.toBeNull();
    expect(row?.pointCount).toBe(4);
    // Trois segments d'environ 1 080 m : une marge large plutôt qu'une valeur
    // figée, la géodésie exacte n'étant pas ce que ce test cherche à prouver.
    expect(row?.distanceM).toBeGreaterThan(3_100);
    expect(row?.distanceM).toBeLessThan(3_400);
    expect(row?.maxSpeedKmh).toBeCloseTo(70, 3);
    expect(row?.avgSpeedKmh).toBeCloseTo((60 + 60 + 1 + 70) / 4, 3);
  });

  /**
   * `LAG()` regarde le point **courant**, pas le précédent : l'intervalle
   * menant à p3 (1 km/h) ne compte pas, même si p2 roulait à 60. Seuls les
   * intervalles menant à p2 (60 km/h) et p4 (70 km/h) comptent — 300 s chacun.
   */
  it('ne compte que les intervalles menant à un point au-dessus du seuil d’arrêt', async () => {
    const row = await db.vehicleDailyStat.findUnique({
      where: { vehicleId_date: { vehicleId, date: day } },
    });

    expect(row?.movingDurationS).toBe(600);
  });

  it('recalcule sans dupliquer la ligne (upsert)', async () => {
    await insertPosition(at(0, 20), 2.04, 13.5, 90);

    await repository.upsertDailyStats(
      new Date('2020-01-15T00:00:00Z'),
      new Date('2020-01-16T00:00:00Z'),
    );

    const rows = await db.vehicleDailyStat.findMany({ where: { vehicleId, date: day } });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.pointCount).toBe(5);
  });

  it("n'agrège rien hors de la fenêtre demandée", async () => {
    const rows = await db.vehicleDailyStat.findMany({
      where: { vehicleId, date: new Date('2020-01-16T00:00:00.000Z') },
    });
    expect(rows).toHaveLength(0);
  });
});

describe('purge des positions', () => {
  it('dépose une partition entièrement antérieure au seuil', async () => {
    // La partition de janvier 2020, créée par le bloc précédent, est
    // entièrement avant février : un seuil au tout début février doit la
    // déposer d'un coup.
    const before = await db.$queryRaw<{ count: bigint }[]>`
      SELECT count(*) FROM positions
      WHERE device_id = ${deviceId}::uuid AND device_time >= '2020-01-01' AND device_time < '2020-02-01'`;
    expect(Number(before[0]?.count ?? 0n)).toBeGreaterThan(0);

    const result = await repository.purgePositions(new Date('2020-02-01T00:00:00Z'));

    expect(result.droppedPartitions).toBeGreaterThanOrEqual(1);

    // `to_regclass` : la partition n'existe plus du tout, distinct d'une
    // partition vidée de ses lignes.
    const exists = await db.$queryRaw<{ regclass: string | null }[]>`
      SELECT to_regclass('"partitions".positions_2020_01')::text AS regclass`;
    expect(exists[0]?.regclass).toBeNull();
  });

  it('efface seulement les lignes antérieures au seuil dans la partition à cheval', async () => {
    const june = new Date('2020-06-15T00:00:00Z');
    await ensureMonth(june);
    await insertPosition(new Date('2020-06-10T00:00:00Z'), 2.0, 13.5, 40);
    await insertPosition(new Date('2020-06-20T00:00:00Z'), 2.0, 13.5, 40);

    const result = await repository.purgePositions(june);

    // Juin n'est pas entièrement avant son propre milieu : la partition
    // reste, seule la ligne du 10 est effacée.
    expect(result.deletedRows).toBe(1);

    const remaining = await db.$queryRaw<{ device_time: Date }[]>`
      SELECT device_time FROM positions
      WHERE device_id = ${deviceId}::uuid AND device_time >= '2020-06-01' AND device_time < '2020-07-01'`;
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.device_time.toISOString().slice(0, 10)).toBe('2020-06-20');
  });
});

describe('purge des jetons de rafraîchissement expirés', () => {
  let userId: string;

  beforeAll(async () => {
    const user = await db.user.create({
      data: {
        username: `retention.${RUN}`,
        passwordHash: 'empreinte-sans-importance',
        fullName: 'Compte de test — rétention',
        role: 'OPERATEUR',
        unitId,
      },
    });
    userId = user.id;

    await db.refreshToken.createMany({
      data: [
        {
          id: randomUUID(),
          familyId: randomUUID(),
          userId,
          expiresAt: new Date('2020-01-01T00:00:00Z'),
        },
        {
          id: randomUUID(),
          familyId: randomUUID(),
          userId,
          expiresAt: new Date('2999-01-01T00:00:00Z'),
        },
      ],
    });
  });

  afterAll(async () => {
    await db.refreshToken.deleteMany({ where: { userId } });
    await db.user.delete({ where: { id: userId } });
  });

  it('supprime les jetons expirés, laisse les autres', async () => {
    const deleted = await repository.purgeExpiredRefreshTokens(new Date());

    expect(deleted).toBeGreaterThanOrEqual(1);

    const remaining = await db.refreshToken.findMany({ where: { userId } });
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.expiresAt.getUTCFullYear()).toBe(2999);
  });
});
