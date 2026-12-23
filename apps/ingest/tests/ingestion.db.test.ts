// Tests d'intégration de l'ingestion (TASKS.md 1.9).
//
// Ce qui distingue ces tests des précédents : rien n'est simulé. Le service est
// monté avec ses dépendances réelles, il écrit dans un vrai PostgreSQL, et les
// garanties vérifiées ici ne sont pas dans le code TypeScript — elles sont dans
// la base :
//
//   - l'idempotence tient à la clé primaire `(device_id, device_time)` ;
//   - le rattachement au véhicule tient à un trigger `SECURITY DEFINER` ;
//   - la fraîcheur du cache de flotte tient à la garde anti-retard d'un autre
//     trigger.
//
// Les tests unitaires les décrivent ; seuls ceux-ci les prouvent.

import { getDb } from '@sentinel/db';
import { generateDeviceKey, hashSecret } from '@sentinel/shared/crypto';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { logger } from '../src/logger';
import { createIngestService } from '../src/service';

const db = getDb();

/** Suffixe unique : deux exécutions concurrentes ne doivent pas se gêner. */
const RUN = Math.random().toString(36).slice(2, 8).toUpperCase();

/** Débit très large : ces tests éprouvent l'écriture, pas la limitation. */
function service(now?: () => Date) {
  return createIngestService({ ratePerMinute: 100_000, burst: 100_000, ...(now ? { now } : {}) });
}

type Terminal = { deviceId: string; vehicleId: string; key: string; prefix: string };

const created: Terminal[] = [];
let unitId: string;

/** Crée une unité, un véhicule, un terminal et leur affectation ouverte. */
async function createTerminal(
  label: string,
  options: { revoked?: boolean } = {},
): Promise<Terminal> {
  const { key, prefix } = generateDeviceKey();

  const vehicle = await db.vehicle.create({
    data: { callSign: `T${RUN}-${label}`, type: 'LEGER', unitId },
  });

  const device = await db.device.create({
    data: {
      serial: `TST-${RUN}-${label}`,
      keyHash: await hashSecret(key),
      keyPrefix: prefix,
      isRevoked: options.revoked ?? false,
    },
  });

  await db.deviceAssignment.create({
    data: {
      deviceId: device.id,
      vehicleId: vehicle.id,
      startedAt: new Date(Date.now() - 30 * 24 * 3_600_000),
    },
  });

  const terminal = { deviceId: device.id, vehicleId: vehicle.id, key, prefix };
  created.push(terminal);

  return terminal;
}

function frame(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    deviceTime: new Date().toISOString(),
    lat: 13.51,
    lon: 2.11,
    speedKmh: 42.5,
    headingDeg: 90,
    batteryPct: 80,
    ignition: true,
    seq: 1,
    ...overrides,
  };
}

function post(key: string, body: object, now?: () => Date) {
  return request(service(now)).post('/ingest/positions').set('X-Device-Key', key).send(body);
}

async function positionsOf(deviceId: string) {
  return db.$queryRaw<
    {
      device_time: Date;
      vehicle_id: string | null;
      lat: number;
      lon: number;
      speed_kmh: number | null;
      seq: number | null;
    }[]
  >`SELECT device_time, vehicle_id, ST_Y(geom::geometry) AS lat, ST_X(geom::geometry) AS lon,
           speed_kmh, seq
      FROM positions WHERE device_id = ${deviceId}::uuid ORDER BY device_time`;
}

beforeAll(async () => {
  const unit = await db.unit.create({ data: { code: `TST-${RUN}`, name: `Unité de test ${RUN}` } });
  unitId = unit.id;
});

afterAll(async () => {
  const deviceIds = created.map((terminal) => terminal.deviceId);
  const vehicleIds = created.map((terminal) => terminal.vehicleId);

  if (deviceIds.length > 0) {
    await db.$executeRaw`DELETE FROM positions WHERE device_id = ANY(${deviceIds}::uuid[])`;
  }
  await db.deadLetter.deleteMany({
    where: { deviceKeyPrefix: { in: created.map((terminal) => terminal.prefix) } },
  });
  await db.deviceAssignment.deleteMany({ where: { deviceId: { in: deviceIds } } });
  await db.device.deleteMany({ where: { id: { in: deviceIds } } });
  // `vehicle_last_position` suit en cascade (tâche 1.3).
  await db.vehicle.deleteMany({ where: { id: { in: vehicleIds } } });
  await db.unit.delete({ where: { id: unitId } });
});

beforeEach(() => {
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('trame valide', () => {
  it('écrit la position et la rattache à son véhicule', async () => {
    const terminal = await createTerminal('VALID');
    const deviceTime = new Date();

    const response = await post(terminal.key, frame({ deviceTime: deviceTime.toISOString() }));

    expect(response.status).toBe(202);
    expect(response.body).toEqual({ received: 1, stored: 1, duplicates: 0, rejected: 0 });

    const rows = await positionsOf(terminal.deviceId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.device_time.toISOString()).toBe(deviceTime.toISOString());
    // Dérivé en base par le trigger, jamais fourni par le service (SECURITY.md §2).
    expect(rows[0]?.vehicle_id).toBe(terminal.vehicleId);
    expect(rows[0]?.lat).toBeCloseTo(13.51, 6);
    expect(rows[0]?.lon).toBeCloseTo(2.11, 6);
    expect(rows[0]?.speed_kmh).toBeCloseTo(42.5, 1);
  });

  it('met à jour le cache de flotte interrogé par le snapshot', async () => {
    const terminal = await createTerminal('CACHE');
    await post(terminal.key, frame({ lat: 13.6, lon: 2.2 }));

    const cache = await db.vehicleLastPosition.findUnique({
      where: { vehicleId: terminal.vehicleId },
    });

    expect(cache).not.toBeNull();
    expect(cache?.deviceId).toBe(terminal.deviceId);
    expect(cache?.batteryPct).toBe(80);
  });

  /** La fenêtre de fraîcheur du PRD : 48 h en arrière restent rattrapables. */
  it('accepte une trame vieille de 47 heures et lui crée sa partition', async () => {
    const terminal = await createTerminal('ANCIEN');
    const old = new Date(Date.now() - 47 * 3_600_000);

    const response = await post(terminal.key, frame({ deviceTime: old.toISOString() }));

    expect(response.body).toMatchObject({ stored: 1 });
    expect(await positionsOf(terminal.deviceId)).toHaveLength(1);
  });
});

describe('trame invalide', () => {
  /** PRD.md §2 F1 : jamais silencieusement perdue. */
  it.each([
    ['coordonnée hors bornes', { lat: 91 }],
    ['position nulle', { lat: 0, lon: 0 }],
    ['vitesse invraisemblable', { speedKmh: 900 }],
    ['champ inconnu', { lattitude: 13.5 }],
  ])('range une %s en dead_letter, sans rien écrire dans positions', async (label, overrides) => {
    const terminal = await createTerminal(`INV${label.length}`);
    const payload = frame(overrides);

    const response = await post(terminal.key, payload);

    expect(response.status).toBe(202);
    expect(response.body).toMatchObject({ received: 1, stored: 0, rejected: 1 });
    expect(await positionsOf(terminal.deviceId)).toHaveLength(0);

    const rebuts = await db.deadLetter.findMany({ where: { deviceKeyPrefix: terminal.prefix } });
    expect(rebuts).toHaveLength(1);
    expect(rebuts[0]?.reason).toContain('INVALID_FRAME');
    expect(rebuts[0]?.rawPayload).toEqual(payload);
  });

  it.each([
    ['trop ancienne', -49 * 3_600_000],
    ['trop dans le futur', 10 * 60_000],
  ])('refuse une trame %s', async (_label, offsetMs) => {
    const terminal = await createTerminal(`TIME${offsetMs > 0 ? 'F' : 'P'}`);
    const deviceTime = new Date(Date.now() + offsetMs);

    const response = await post(terminal.key, frame({ deviceTime: deviceTime.toISOString() }));

    expect(response.body).toMatchObject({ stored: 0, rejected: 1 });
    expect(await positionsOf(terminal.deviceId)).toHaveLength(0);
  });

  /**
   * Une trame invalide n'invalide pas ses voisines : refuser le lot entier
   * pour un point aberrant perdrait tous les autres.
   */
  it("n'écarte que la trame fautive au sein d'un lot", async () => {
    const terminal = await createTerminal('MIXTE');
    const base = Date.now();

    const response = await post(terminal.key, [
      frame({ deviceTime: new Date(base - 3_000).toISOString() }),
      frame({ deviceTime: new Date(base - 2_000).toISOString(), lat: 91 }),
      frame({ deviceTime: new Date(base - 1_000).toISOString() }),
    ]);

    expect(response.body).toMatchObject({ received: 3, stored: 2, rejected: 1 });
    expect(await positionsOf(terminal.deviceId)).toHaveLength(2);
  });

  /** La clé authentifiée fait foi ; le corps ne désigne pas le terminal. */
  it("refuse une trame qui se réclame d'un autre terminal", async () => {
    const terminal = await createTerminal('USURP');
    const autre = await createTerminal('CIBLE');

    const response = await post(terminal.key, frame({ deviceId: autre.deviceId }));

    expect(response.body).toMatchObject({ stored: 0, rejected: 1 });
    expect(await positionsOf(autre.deviceId)).toHaveLength(0);

    const rebuts = await db.deadLetter.findMany({ where: { deviceKeyPrefix: terminal.prefix } });
    expect(rebuts[0]?.reason).toContain('DEVICE_MISMATCH');
  });
});

describe('doublon', () => {
  /** La garantie est portée par la clé primaire, pas par le code. */
  it('ignore une trame rejouée sans créer de seconde ligne', async () => {
    const terminal = await createTerminal('DOUBLE');
    const deviceTime = new Date().toISOString();

    const première = await post(terminal.key, frame({ deviceTime }));
    const seconde = await post(terminal.key, frame({ deviceTime, speedKmh: 10, seq: 99 }));

    expect(première.body).toMatchObject({ stored: 1, duplicates: 0 });
    expect(seconde.body).toMatchObject({ stored: 0, duplicates: 1 });

    const rows = await positionsOf(terminal.deviceId);
    expect(rows).toHaveLength(1);
    // La ligne d'origine est conservée telle quelle : un rejeu n'écrase rien.
    expect(rows[0]?.speed_kmh).toBeCloseTo(42.5, 1);
    expect(rows[0]?.seq).toBe(1);
  });

  /** Un doublon n'est pas une erreur : la liaison a coupé pendant l'accusé. */
  it('ne range pas un doublon en dead_letter', async () => {
    const terminal = await createTerminal('DBLNOD');
    const deviceTime = new Date().toISOString();

    await post(terminal.key, frame({ deviceTime }));
    await post(terminal.key, frame({ deviceTime }));

    expect(await db.deadLetter.count({ where: { deviceKeyPrefix: terminal.prefix } })).toBe(0);
  });

  it('dédoublonne aussi à l’intérieur d’un même lot', async () => {
    const terminal = await createTerminal('DBLLOT');
    const deviceTime = new Date().toISOString();

    const response = await post(terminal.key, [frame({ deviceTime }), frame({ deviceTime })]);

    expect(response.body).toMatchObject({ received: 2, stored: 1, duplicates: 1 });
    expect(await positionsOf(terminal.deviceId)).toHaveLength(1);
  });

  /**
   * Reprise après coupure : le terminal n'a pas reçu l'accusé, il rejoue son
   * lot entier. Aucune perte, aucune ligne en double — c'est ce qui permet à
   * un terminal de ne jamais rien jeter.
   */
  it('absorbe le rejeu intégral d’un lot après une réponse perdue', async () => {
    const terminal = await createTerminal('REPRISE');
    const base = Date.now();
    const lot = Array.from({ length: 5 }, (_, index) =>
      frame({ deviceTime: new Date(base - index * 10_000).toISOString(), seq: index + 1 }),
    );

    const première = await post(terminal.key, lot);
    const rejeu = await post(terminal.key, lot);

    expect(première.body).toMatchObject({ stored: 5, duplicates: 0 });
    expect(rejeu.body).toMatchObject({ stored: 0, duplicates: 5, rejected: 0 });
    expect(await positionsOf(terminal.deviceId)).toHaveLength(5);
  });
});

describe('lot hors ordre', () => {
  it('écrit toutes les trames quel que soit leur ordre d’arrivée', async () => {
    const terminal = await createTerminal('ORDRE');
    const base = Date.now();
    const instants = [4, 1, 5, 2, 3].map((minutes) => new Date(base - minutes * 60_000));

    const response = await post(
      terminal.key,
      instants.map((deviceTime) => frame({ deviceTime: deviceTime.toISOString() })),
    );

    expect(response.body).toMatchObject({ received: 5, stored: 5 });

    const rows = await positionsOf(terminal.deviceId);
    expect(rows.map((row) => row.device_time.getTime())).toEqual(
      [...instants].sort((a, b) => a.getTime() - b.getTime()).map((date) => date.getTime()),
    );
  });

  /**
   * Le cœur du scénario `rafale-differee` : une trame arrivée en retard ne doit
   * pas faire reculer le véhicule sur la carte des opérateurs.
   */
  it('laisse le cache de flotte sur la position la plus récente, pas la dernière reçue', async () => {
    const terminal = await createTerminal('RAFALE');
    const base = Date.now();
    const récente = new Date(base - 60_000);
    const ancienne = new Date(base - 25 * 60_000);

    await post(terminal.key, [
      frame({ deviceTime: récente.toISOString(), lat: 13.6, lon: 2.2, speedKmh: 60 }),
      frame({ deviceTime: ancienne.toISOString(), lat: 13.4, lon: 2.0, speedKmh: 10 }),
    ]);

    const cache = await db.vehicleLastPosition.findUnique({
      where: { vehicleId: terminal.vehicleId },
    });

    expect(cache?.deviceTime.getTime()).toBe(récente.getTime());
    expect(cache?.speedKmh).toBeCloseTo(60, 1);
  });
});

describe('clé de terminal', () => {
  it('refuse une clé inconnue sans rien écrire', async () => {
    const { key } = generateDeviceKey();
    const avant = await db.deadLetter.count();

    const response = await post(key, frame());

    expect(response.status).toBe(401);
    expect(await db.deadLetter.count()).toBe(avant);
  });

  it('refuse une clé révoquée', async () => {
    const terminal = await createTerminal('REVOQ', { revoked: true });

    const response = await post(terminal.key, frame());

    expect(response.status).toBe(401);
    expect(await positionsOf(terminal.deviceId)).toHaveLength(0);
  });

  /** Connaître le préfixe — public par construction — ne doit rien ouvrir. */
  it('refuse une clé dont seul le préfixe est correct', async () => {
    const terminal = await createTerminal('PREFIX');
    const contrefaçon = terminal.prefix + generateDeviceKey().key.slice(8);

    const response = await post(contrefaçon, frame());

    expect(response.status).toBe(401);
    expect(await positionsOf(terminal.deviceId)).toHaveLength(0);
  });

  it('révoque effectivement un terminal jusque-là accepté', async () => {
    const terminal = await createTerminal('BASCULE');
    const app = service();

    const avant = await request(app)
      .post('/ingest/positions')
      .set('X-Device-Key', terminal.key)
      .send(frame());
    expect(avant.status).toBe(202);

    await db.device.update({ where: { id: terminal.deviceId }, data: { isRevoked: true } });

    // Application neuve : le cache de vérification d'une clé dure 60 s
    // (SECURITY.md §2), et ce test porte sur la révocation, pas sur le cache.
    const après = await post(terminal.key, frame({ deviceTime: new Date().toISOString(), seq: 2 }));
    expect(après.status).toBe(401);

    expect(await positionsOf(terminal.deviceId)).toHaveLength(1);
  });
});

/**
 * Fraîcheur du terminal (TASKS.md 3.8).
 *
 * `devices.last_seen_at` est ce qui distingue, dans le tableau de bord santé, un
 * terminal actif d'un terminal silencieux. Il est tenu par le trigger
 * `positions_touch_device` et non par ce service : SECURITY.md §2 ne lui accorde
 * que `SELECT` sur `devices`.
 */
describe('fraîcheur du terminal', () => {
  it('avance last_seen_at et reprend la batterie à chaque trame acceptée', async () => {
    const terminal = await createTerminal('FRESH');

    const before = await db.device.findUniqueOrThrow({ where: { id: terminal.deviceId } });
    expect(before.lastSeenAt).toBeNull();

    await post(terminal.key, frame({ batteryPct: 64 })).expect(202);

    const after = await db.device.findUniqueOrThrow({ where: { id: terminal.deviceId } });
    expect(after.lastSeenAt).not.toBeNull();
    expect(after.batteryPct).toBe(64);
  });

  /** Une trame sans mesure ne doit pas effacer la dernière batterie connue. */
  it('conserve la dernière batterie connue quand la trame n’en porte pas', async () => {
    const terminal = await createTerminal('BATT');

    await post(terminal.key, frame({ batteryPct: 55 })).expect(202);
    await post(
      terminal.key,
      frame({ batteryPct: null, deviceTime: new Date().toISOString() }),
    ).expect(202);

    const device = await db.device.findUniqueOrThrow({ where: { id: terminal.deviceId } });
    expect(device.batteryPct).toBe(55);
  });

  /**
   * Le scénario `rafale-differee` : une trame vieille de vingt minutes arrive
   * maintenant. Elle ne doit pas faire reculer la fraîcheur — le terminal vient
   * précisément de donner de ses nouvelles.
   */
  it('ne fait jamais reculer la fraîcheur', async () => {
    const terminal = await createTerminal('LATE');

    await post(terminal.key, frame()).expect(202);
    const first = await db.device.findUniqueOrThrow({ where: { id: terminal.deviceId } });

    await post(
      terminal.key,
      frame({ deviceTime: new Date(Date.now() - 20 * 60_000).toISOString() }),
    ).expect(202);

    const second = await db.device.findUniqueOrThrow({ where: { id: terminal.deviceId } });
    expect(second.lastSeenAt?.getTime()).toBeGreaterThanOrEqual(first.lastSeenAt?.getTime() ?? 0);
  });

  it('ne touche pas au terminal quand la trame est rejetée', async () => {
    const terminal = await createTerminal('REJET');

    await post(terminal.key, frame({ lat: 95 })).expect(202);

    const device = await db.device.findUniqueOrThrow({ where: { id: terminal.deviceId } });
    expect(device.lastSeenAt).toBeNull();
  });
});
