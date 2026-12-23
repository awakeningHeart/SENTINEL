// Le moteur d'alertes contre un vrai PostgreSQL + PostGIS (TASKS.md phase 5).
//
// C'est ici que se vérifie le critère de sortie : « chaque scénario du
// simulateur produit exactement l'alerte attendue, une seule fois ». Les tests
// de règles éprouvent des décisions sur des nombres ; ceux-ci éprouvent la
// chaîne entière — trames en base, distances calculées par PostGIS contre les
// zones du seed, précédence des configurations, anti-rebond, diffusion.
//
// Ce qu'aucun test unitaire ne pourrait établir :
//
//   - **la distance signée**. Le signe, l'unité et la référence (frontière ou
//     surface) viennent de PostGIS. Une erreur de convention y donnerait une
//     hystérésis inversée, qui déclencherait au cœur de la zone et se tairait
//     dehors — sans qu'aucune règle soit fausse.
//   - **la portée des zones**. La zone d'opérations du seed appartient à la
//     compagnie de Niamey ; qu'elle contraigne ses véhicules et eux seuls tient
//     à la remontée d'organigramme du CTE récursif.
//   - **l'anti-rebond**, qui est une clause `WHERE NOT EXISTS` et non du
//     TypeScript.
//
// Un véhicule par scénario, et pas un seul partagé : le contraste est ce qui
// prouve que l'alerte va au bon véhicule, exactement comme le simulateur ne
// dérange que le premier de sa flotte.
//
// Prérequis : `pnpm db:up && pnpm db:deploy && pnpm db:seed`.

import { disconnectDb, getDb } from '@sentinel/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AlertType } from '@sentinel/shared';

import { createAlertEngine } from '../src/modules/alerts/engine';
import { createEvaluationRepository } from '../src/modules/alerts/evaluation-repository';
import type { AlertRow } from '../src/modules/alerts/repository';

const db = getDb();
const repository = createEvaluationRepository();

/** Diffusions observées : le moteur ne doit émettre que sur ouverture réelle. */
const published: { unitId: string; alert: AlertRow }[] = [];

const engine = createAlertEngine({
  repository,
  publish: (unitId, alert) => published.push({ unitId, alert }),
  onError: (error) => {
    throw error;
  },
});

/**
 * Les scénarios, et le point où chacun place son véhicule.
 *
 * Les coordonnées sont choisies contre les zones du seed :
 *
 *   - `Zone d'opérations — Niamey`, AUTORISEE, compagnie GN-NIA, rectangle
 *     2,00 → 2,28 E et 13,42 → 13,62 N ;
 *   - `Berge du fleuve`, INTERDITE, sans unité — donc valable pour tous —, une
 *     bande d'environ 1,7 km de large en travers du fleuve.
 *
 * Le point « nominal » (2,20 E / 13,45 N) est dans la première et loin de la
 * seconde : c'est le seul endroit qui ne déclenche rien.
 */
const NOMINAL = { lat: 13.45, lon: 2.2 };
/** Centre de la bande interdite : ~870 m de sa frontière la plus proche. */
const DEEP_INSIDE_FORBIDDEN = { lat: 13.5125, lon: 2.1025 };
/** 5 km à l'ouest de la zone d'opérations. */
const FAR_OUTSIDE = { lat: 13.5, lon: 1.95 };
/** ~100 m à l'ouest de la même frontière : sous l'hystérésis de 200 m. */
const JUST_OUTSIDE = { lat: 13.5, lon: 1.9991 };

type Fixture = {
  callSign: string;
  vehicleId: string;
  deviceId: string;
};

const FIXTURES = [
  { key: 'nominal', callSign: 'ZZE-NOM', prefix: 'ZZENOM01' },
  { key: 'sortie', callSign: 'ZZE-OUT', prefix: 'ZZEOUT01' },
  { key: 'frontiere', callSign: 'ZZE-BRD', prefix: 'ZZEBRD01' },
  { key: 'interdite', callSign: 'ZZE-INT', prefix: 'ZZEINT01' },
  { key: 'vitesse', callSign: 'ZZE-SPD', prefix: 'ZZESPD01' },
  { key: 'immobilisation', callSign: 'ZZE-STP', prefix: 'ZZESTP01' },
  { key: 'perte-comm', callSign: 'ZZE-MUT', prefix: 'ZZEMUT01' },
  { key: 'batterie', callSign: 'ZZE-BAT', prefix: 'ZZEBAT01' },
  { key: 'tillaberi', callSign: 'ZZE-TIL', prefix: 'ZZETIL01' },
] as const;

type FixtureKey = (typeof FIXTURES)[number]['key'];

const fixtures = new Map<FixtureKey, Fixture>();

/** Identifiants d'alertes présents avant ce fichier : tout le reste sera retiré. */
let preexisting = new Set<string>();

let NIA: string;
let TIL: string;

const minutesAgo = (minutes: number): Date => new Date(Date.now() - minutes * 60_000);

async function unitId(code: string): Promise<string> {
  const unit = await db.unit.findUnique({ where: { code }, select: { id: true } });
  if (!unit) throw new Error(`Seed absent (${code}) : lancer « pnpm db:seed ».`);

  return unit.id;
}

/**
 * Écrit une trame comme le ferait l'ingestion : sans désigner de véhicule.
 *
 * Le rattachement est dérivé par le trigger depuis l'affectation en vigueur, et
 * `devices.last_seen_at` / `devices.battery_pct` par un second trigger. Poser
 * ces colonnes à la main ferait passer les tests à côté de la chaîne réelle —
 * en particulier de la garde qui empêche une trame en retard de faire reculer
 * la fraîcheur.
 */
async function frame(
  fixture: Fixture,
  point: { lat: number; lon: number },
  options: { deviceTime: Date; serverTime?: Date; speedKmh: number; batteryPct?: number },
): Promise<void> {
  await db.$executeRaw`
    INSERT INTO positions (
      device_id, device_time, server_time, geom, speed_kmh, heading_deg, battery_pct, ignition
    ) VALUES (
      ${fixture.deviceId}::uuid,
      ${options.deviceTime}::timestamptz,
      ${options.serverTime ?? options.deviceTime}::timestamptz,
      ST_SetSRID(ST_MakePoint(${point.lon}, ${point.lat}), 4326)::geography,
      ${options.speedKmh}::real, 270, ${options.batteryPct ?? 80}::smallint, true
    )
    ON CONFLICT (device_id, device_time) DO NOTHING`;
}

/** Alertes ouvertes sur un véhicule, les plus récentes d'abord. */
async function alertsOf(
  key: FixtureKey,
  type?: AlertType,
): Promise<{ id: string; type: AlertType }[]> {
  const fixture = fixtures.get(key);
  if (fixture === undefined) throw new Error(`fixture absente : ${key}`);

  return db.alert.findMany({
    where: { vehicleId: fixture.vehicleId, ...(type === undefined ? {} : { type }) },
    orderBy: { triggeredAt: 'desc' },
    select: { id: true, type: true },
  });
}

async function evaluate(...keys: FixtureKey[]): Promise<void> {
  for (const key of keys) {
    const fixture = fixtures.get(key);
    if (fixture === undefined) throw new Error(`fixture absente : ${key}`);

    engine.accept(fixture.vehicleId);
  }

  await engine.flush();
}

beforeAll(async () => {
  NIA = await unitId('GN-NIA');
  TIL = await unitId('GN-TIL');

  const existing = await db.alert.findMany({ select: { id: true } });
  preexisting = new Set(existing.map((row) => row.id));

  for (const spec of FIXTURES) {
    const vehicle = await db.vehicle.upsert({
      where: { callSign: spec.callSign },
      // Un `LEGER` : seuil de vitesse à 110 km/h, celui du seed.
      create: {
        callSign: spec.callSign,
        type: 'LEGER',
        maxSpeedKmh: 110,
        unitId: spec.key === 'tillaberi' ? TIL : NIA,
      },
      update: { unitId: spec.key === 'tillaberi' ? TIL : NIA, maxSpeedKmh: 110, isActive: true },
      select: { id: true },
    });

    const device = await db.device.upsert({
      where: { keyPrefix: spec.prefix },
      create: {
        serial: `ZZ-ENGINE-${spec.prefix}`,
        keyHash: 'sans objet : ce test n’authentifie aucun terminal',
        keyPrefix: spec.prefix,
      },
      // Remis à neuf : un fichier rejoué ne doit pas hériter de la fraîcheur ni
      // du niveau de batterie de la course précédente.
      update: { lastSeenAt: null, batteryPct: null, isRevoked: false },
      select: { id: true },
    });

    await db.$executeRaw`
      DELETE FROM positions WHERE device_id = ${device.id}::uuid`;
    await db.deviceAssignment.deleteMany({ where: { deviceId: device.id } });
    await db.deviceAssignment.create({
      data: { deviceId: device.id, vehicleId: vehicle.id, startedAt: minutesAgo(3 * 24 * 60) },
    });

    fixtures.set(spec.key, {
      callSign: spec.callSign,
      vehicleId: vehicle.id,
      deviceId: device.id,
    });
  }

  const at = (key: FixtureKey): Fixture => {
    const fixture = fixtures.get(key);
    if (fixture === undefined) throw new Error(`fixture absente : ${key}`);

    return fixture;
  };

  // Régime nominal : dans la zone, sous le seuil, liaison vive.
  for (const minutes of [2, 1, 0]) {
    await frame(at('nominal'), NOMINAL, { deviceTime: minutesAgo(minutes), speedKmh: 60 });
    await frame(at('tillaberi'), NOMINAL, { deviceTime: minutesAgo(minutes), speedKmh: 60 });
    await frame(at('vitesse'), NOMINAL, { deviceTime: minutesAgo(minutes + 10), speedKmh: 60 });
    await frame(at('batterie'), NOMINAL, {
      deviceTime: minutesAgo(minutes),
      speedKmh: 50,
      batteryPct: 12,
    });
  }

  // Sortie de zone : deux positions consécutives à 5 km à l'ouest.
  await frame(at('sortie'), NOMINAL, { deviceTime: minutesAgo(4), speedKmh: 90 });
  await frame(at('sortie'), FAR_OUTSIDE, { deviceTime: minutesAgo(2), speedKmh: 90 });
  await frame(at('sortie'), FAR_OUTSIDE, { deviceTime: minutesAgo(1), speedKmh: 90 });

  // Frontière : deux positions à cent mètres dehors, sous l'hystérésis.
  await frame(at('frontiere'), JUST_OUTSIDE, { deviceTime: minutesAgo(2), speedKmh: 4 });
  await frame(at('frontiere'), JUST_OUTSIDE, { deviceTime: minutesAgo(1), speedKmh: 4 });

  // Zone interdite : deux positions au cœur de la bande.
  await frame(at('interdite'), DEEP_INSIDE_FORBIDDEN, { deviceTime: minutesAgo(2), speedKmh: 40 });
  await frame(at('interdite'), DEEP_INSIDE_FORBIDDEN, { deviceTime: minutesAgo(1), speedKmh: 40 });

  // Excès de vitesse : une pointe à 180 km/h, seuil du véhicule à 110.
  await frame(at('vitesse'), NOMINAL, { deviceTime: minutesAgo(1), speedKmh: 180 });

  // Immobilisation : quarante minutes sous le seuil d'arrêt, liaison vive.
  await frame(at('immobilisation'), NOMINAL, { deviceTime: minutesAgo(60), speedKmh: 50 });
  for (const minutes of [45, 30, 15, 5, 1]) {
    await frame(at('immobilisation'), NOMINAL, { deviceTime: minutesAgo(minutes), speedKmh: 0 });
  }

  // Perte de communication : dernière trame reçue il y a quarante minutes.
  await frame(at('perte-comm'), NOMINAL, { deviceTime: minutesAgo(40), speedKmh: 50 });
});

afterAll(async () => {
  const vehicleIds = [...fixtures.values()].map((fixture) => fixture.vehicleId);
  const deviceIds = [...fixtures.values()].map((fixture) => fixture.deviceId);

  // Le balayage périodique évalue toute la flotte : il a pu ouvrir des alertes
  // sur des véhicules du seed si un simulateur a tourné avant. Tout ce qui
  // n'existait pas au départ est retiré, pas seulement ce qui vise ce fichier.
  const created = await db.alert.findMany({ select: { id: true } });
  await db.alert.deleteMany({
    where: { id: { in: created.map((row) => row.id).filter((id) => !preexisting.has(id)) } },
  });

  await db.$executeRaw`DELETE FROM positions WHERE device_id = ANY(${deviceIds}::uuid[])`;
  await db.deviceAssignment.deleteMany({ where: { deviceId: { in: deviceIds } } });
  await db.vehicle.deleteMany({ where: { id: { in: vehicleIds } } });
  await db.device.deleteMany({ where: { id: { in: deviceIds } } });

  await disconnectDb();
});

describe('lecture du contexte', () => {
  it('rend la trace la plus récente en tête', async () => {
    const fixture = fixtures.get('sortie');
    const [track] = await repository.tracks([fixture?.vehicleId ?? '']);

    expect(track?.callSign).toBe('ZZE-OUT');
    expect(track?.maxSpeedKmh).toBe(110);

    const times = track?.recent.map((point) => point.fix.deviceTime.getTime()) ?? [];
    expect(times).toEqual([...times].sort((a, b) => b - a));
  });

  /**
   * Le signe est la convention dont tout dépend : positif dedans, négatif
   * dehors. L'inverser rendrait l'hystérésis symétriquement fausse, sans
   * qu'aucune règle cesse d'être correcte.
   */
  it('mesure une distance signée à la frontière', async () => {
    const outside = fixtures.get('sortie');
    const inside = fixtures.get('interdite');

    const [outsideTrack] = await repository.tracks([outside?.vehicleId ?? '']);
    const [insideTrack] = await repository.tracks([inside?.vehicleId ?? '']);

    const allowed = outsideTrack?.recent[0]?.zones.find((z) => z.kind === 'AUTORISEE');
    const forbidden = insideTrack?.recent[0]?.zones.find((z) => z.kind === 'INTERDITE');

    // Cinq kilomètres à l'ouest de la zone d'opérations.
    expect(allowed?.signedDistanceM).toBeLessThan(-4_000);
    // Environ 870 m de la frontière la plus proche de la bande interdite.
    expect(forbidden?.signedDistanceM).toBeGreaterThan(500);
  });

  /**
   * La zone d'opérations appartient à la compagnie de Niamey : un véhicule de
   * Tillabéri ne doit pas la voir. La zone interdite, elle, n'a pas d'unité et
   * vaut pour tous.
   */
  it("n'applique à un véhicule que les zones de sa chaîne d'unités", async () => {
    const til = fixtures.get('tillaberi');
    const [track] = await repository.tracks([til?.vehicleId ?? '']);
    const kinds = track?.recent[0]?.zones.map((zone) => zone.kind) ?? [];

    expect(kinds).not.toContain('AUTORISEE');
  });

  it('rend une trace vide pour un véhicule sans position', async () => {
    const orphan = await db.vehicle.create({
      data: { callSign: 'ZZE-ORPHELIN', type: 'AUTRE', unitId: NIA },
      select: { id: true },
    });

    const [track] = await repository.tracks([orphan.id]);

    expect(track?.recent).toEqual([]);

    await db.vehicle.delete({ where: { id: orphan.id } });
  });
});

describe('règles à la position', () => {
  it("n'ouvre rien sur un véhicule en régime nominal", async () => {
    await evaluate('nominal');

    expect(await alertsOf('nominal')).toEqual([]);
  });

  it('ouvre SORTIE_DE_ZONE sur deux positions hors de la zone autorisée', async () => {
    await evaluate('sortie');

    const alerts = await alertsOf('sortie');

    expect(alerts.map((alert) => alert.type)).toEqual(['SORTIE_DE_ZONE']);
  });

  /** L'hystérésis de 200 m, mesurée par PostGIS et non par arithmétique de degrés. */
  it("n'ouvre rien à cent mètres de la frontière", async () => {
    await evaluate('frontiere');

    expect(await alertsOf('frontiere')).toEqual([]);
  });

  it('ouvre ENTREE_ZONE_INTERDITE au cœur de la bande', async () => {
    await evaluate('interdite');

    const alerts = await alertsOf('interdite');

    expect(alerts.map((alert) => alert.type)).toEqual(['ENTREE_ZONE_INTERDITE']);
  });

  it('ouvre EXCES_VITESSE au-dessus du seuil du véhicule', async () => {
    await evaluate('vitesse');

    const alerts = await alertsOf('vitesse');

    expect(alerts.map((alert) => alert.type)).toEqual(['EXCES_VITESSE']);
  });

  it('fige dans le contexte ce qui a permis de décider', async () => {
    const alert = await db.alert.findFirst({
      where: { vehicleId: fixtures.get('interdite')?.vehicleId, type: 'ENTREE_ZONE_INTERDITE' },
      select: { context: true, severity: true },
    });

    expect(alert?.severity).toBe('URGENTE');
    expect(alert?.context).toMatchObject({
      callSign: 'ZZE-INT',
      geofenceName: 'Berge du fleuve — accès interdit',
      hysteresisM: 200,
      confirmations: 2,
    });
  });
});

describe('balayage périodique', () => {
  it('ouvre les trois règles par absence sur les bons véhicules', async () => {
    await engine.tick();

    expect((await alertsOf('immobilisation')).map((a) => a.type)).toEqual(['IMMOBILISATION']);
    expect((await alertsOf('perte-comm')).map((a) => a.type)).toEqual(['PERTE_COMM']);
    expect((await alertsOf('batterie')).map((a) => a.type)).toEqual(['BATTERIE_FAIBLE']);
  });

  it("n'ouvre aucune alerte par absence sur un véhicule nominal", async () => {
    expect(await alertsOf('nominal')).toEqual([]);
  });

  /**
   * Le scénario `rafale-differee` vu par la fraîcheur : un terminal qui vide sa
   * file émet des trames anciennes mais bien reçues. `devices.last_seen_at`
   * suit `server_time` et ne recule pas, donc la liaison reste vivante.
   */
  it('ne déclare pas silencieux un terminal qui rattrape son retard', async () => {
    const mute = fixtures.get('perte-comm');
    if (mute === undefined) throw new Error('fixture absente');

    await db.alert.deleteMany({ where: { vehicleId: mute.vehicleId } });

    // Une trame vieille d'une heure, reçue à l'instant : c'est exactement la
    // rafale différée.
    await frame(mute, NOMINAL, {
      deviceTime: minutesAgo(60),
      serverTime: new Date(),
      speedKmh: 50,
    });

    await engine.tick();

    expect(await alertsOf('perte-comm', 'PERTE_COMM')).toEqual([]);
  });
});

describe('anti-rebond (TASKS.md 5.5)', () => {
  it("n'ouvre qu'une alerte tant que la condition dure", async () => {
    await evaluate('sortie');
    await evaluate('sortie');
    await evaluate('sortie');

    expect(await alertsOf('sortie', 'SORTIE_DE_ZONE')).toHaveLength(1);
  });

  it('ne diffuse pas les déclenchements écartés', async () => {
    const before = published.length;

    await evaluate('sortie');

    expect(published.length).toBe(before);
  });

  /** Une alerte acquittée est prise en charge : en rouvrir une seconde effacerait le geste. */
  it('reste muet sur une alerte seulement acquittée', async () => {
    const [alert] = await alertsOf('sortie', 'SORTIE_DE_ZONE');
    if (alert === undefined) throw new Error('alerte attendue');

    await db.alert.update({
      where: { id: alert.id },
      data: { status: 'ACQUITTEE', ackAt: new Date() },
    });

    await evaluate('sortie');

    expect(await alertsOf('sortie', 'SORTIE_DE_ZONE')).toHaveLength(1);
  });

  /** La clôture rouvre la surveillance : c'est ce que « avant résolution » veut dire. */
  it('rouvre une alerte après résolution', async () => {
    const [alert] = await alertsOf('sortie', 'SORTIE_DE_ZONE');
    if (alert === undefined) throw new Error('alerte attendue');

    await db.alert.update({
      where: { id: alert.id },
      data: { status: 'RESOLUE', resolvedAt: new Date(), resolution: 'demi-tour ordonné' },
    });

    await evaluate('sortie');

    expect(await alertsOf('sortie', 'SORTIE_DE_ZONE')).toHaveLength(2);
  });
});

describe('configuration enregistrée', () => {
  it('respecte une règle désactivée pour le véhicule', async () => {
    const fixture = fixtures.get('vitesse');
    if (fixture === undefined) throw new Error('fixture absente');

    await db.alert.deleteMany({ where: { vehicleId: fixture.vehicleId } });

    const rule = await db.alertRule.create({
      data: {
        type: 'EXCES_VITESSE',
        scopeVehicleId: fixture.vehicleId,
        params: { toleranceKmh: 5 },
        isEnabled: false,
      },
      select: { id: true },
    });

    await evaluate('vitesse');
    expect(await alertsOf('vitesse')).toEqual([]);

    await db.alertRule.update({ where: { id: rule.id }, data: { isEnabled: true } });
    await evaluate('vitesse');
    expect((await alertsOf('vitesse')).map((a) => a.type)).toEqual(['EXCES_VITESSE']);

    await db.alertRule.delete({ where: { id: rule.id } });
  });

  it("applique un seuil relevé par une règle d'unité", async () => {
    const fixture = fixtures.get('vitesse');
    if (fixture === undefined) throw new Error('fixture absente');

    await db.alert.deleteMany({ where: { vehicleId: fixture.vehicleId } });

    const rule = await db.alertRule.create({
      // 180 km/h mesurés, seuil du véhicule à 110 : une tolérance de 50 place
      // la limite à 160 et laisse l'alerte partir ; le maximum admis par le
      // schéma est 50, ce qui suffit à montrer que le paramètre est bien lu.
      data: { type: 'EXCES_VITESSE', scopeUnitId: NIA, params: { toleranceKmh: 50 } },
      select: { id: true },
    });

    await evaluate('vitesse');

    const alert = await db.alert.findFirst({
      where: { vehicleId: fixture.vehicleId, type: 'EXCES_VITESSE' },
      select: { context: true },
    });

    expect(alert?.context).toMatchObject({ toleranceKmh: 50, overByKmh: 20 });

    await db.alertRule.delete({ where: { id: rule.id } });
  });
});

describe('diffusion', () => {
  it("diffuse chaque ouverture vers l'unité du véhicule", () => {
    const fixture = fixtures.get('interdite');
    const emitted = published.filter((entry) => entry.alert.vehicleId === fixture?.vehicleId);

    expect(emitted).not.toHaveLength(0);
    expect(emitted.every((entry) => entry.unitId === NIA)).toBe(true);
    expect(emitted[0]?.alert.status).toBe('ACTIVE');
  });
});
