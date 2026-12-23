// Historique contre un vrai PostgreSQL (TASKS.md 3.2 à 3.4).
//
// Ce fichier existe pour ce que le faux dépôt ne peut pas prouver :
//
//   - `ST_Length` sur la trajectoire rend une distance **géodésique**, en mètres ;
//   - `ST_SimplifyPreserveTopology` réduit la trace en conservant les points
//     d'origine, horodatage compris — la reconstruction par l'ordonnée M, qui est
//     l'astuce la plus fragile du module ;
//   - la détection d'arrêts par îlots regroupe bien les tranches homogènes ;
//   - le curseur `(device_time, device_id)` ne saute ni ne répète aucune ligne,
//     y compris lorsque le véhicule a changé de terminal en cours de fenêtre ;
//   - l'export en flux relit toutes les tranches.
//
// Une trace synthétique est écrite pour l'occasion : le seed ne contient aucune
// position (c'est le simulateur qui les produit), et un test qui dépendrait d'un
// simulateur lancé à la main ne serait pas reproductible.
//
// Prérequis : `pnpm db:up && pnpm db:deploy && pnpm db:seed`.

import { disconnectDb, getDb } from '@sentinel/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createPositionsRepository } from '../src/modules/positions/repository';
import type { PositionRow, Window } from '../src/modules/positions/repository';

const db = getDb();
const repository = createPositionsRepository();

/** Indicatif du véhicule de test, retiré en fin de fichier. */
const CALL_SIGN = 'ZZH-01';

/** Deux terminaux : le véhicule change d'équipement au milieu de la fenêtre. */
const DEVICE_A = 'eeeeeeee-0001-4000-8000-000000000001';
const DEVICE_B = 'eeeeeeee-0002-4000-8000-000000000002';

/** Base de temps de la trace, dans le passé proche pour rester dans une partition ouverte. */
const T0 = new Date('2026-08-12T06:00:00.000Z');

const minute = (index: number): Date => new Date(T0.getTime() + index * 60_000);

let vehicleId: string;
let window: Window;

/**
 * Trace écrite en base.
 *
 * Un trajet en ligne droite vers l'est, une immobilisation de vingt minutes au
 * milieu, puis la reprise. Les coordonnées sont choisies pour que la distance
 * attendue soit calculable à la main : à 13,5° de latitude, un degré de longitude
 * vaut environ 108 km.
 */
const TRACE: { at: Date; lat: number; lon: number; speedKmh: number; deviceId: string }[] = [
  { at: minute(0), lat: 13.5, lon: 2.0, speedKmh: 60, deviceId: DEVICE_A },
  { at: minute(5), lat: 13.5, lon: 2.01, speedKmh: 60, deviceId: DEVICE_A },
  { at: minute(10), lat: 13.5, lon: 2.02, speedKmh: 55, deviceId: DEVICE_A },
  // Immobilisation : cinq points sous 3 km/h, étalés sur vingt minutes.
  { at: minute(15), lat: 13.5, lon: 2.03, speedKmh: 1, deviceId: DEVICE_A },
  { at: minute(20), lat: 13.5, lon: 2.03, speedKmh: 0, deviceId: DEVICE_A },
  { at: minute(25), lat: 13.5, lon: 2.03, speedKmh: 0, deviceId: DEVICE_B },
  { at: minute(30), lat: 13.5, lon: 2.03, speedKmh: 2, deviceId: DEVICE_B },
  { at: minute(35), lat: 13.5, lon: 2.03, speedKmh: 1, deviceId: DEVICE_B },
  // Reprise.
  { at: minute(40), lat: 13.5, lon: 2.04, speedKmh: 70, deviceId: DEVICE_B },
  { at: minute(45), lat: 13.5, lon: 2.05, speedKmh: 80, deviceId: DEVICE_B },
];

/** Retire toutes les positions des deux terminaux de test. */
async function clearPositions(): Promise<void> {
  await db.$executeRaw`
    DELETE FROM positions WHERE device_id IN (${DEVICE_A}::uuid, ${DEVICE_B}::uuid)`;
}

/**
 * Écrit un point comme le ferait l'ingestion : sans désigner de véhicule.
 *
 * Le rattachement est dérivé par le trigger à partir de l'affectation en vigueur
 * — c'est précisément la chaîne que la lecture doit retrouver.
 */
async function insert(point: (typeof TRACE)[number]): Promise<void> {
  await db.$executeRaw`
    INSERT INTO positions (
      device_id, device_time, server_time, geom, speed_kmh, heading_deg, battery_pct, ignition, seq
    ) VALUES (
      ${point.deviceId}::uuid,
      ${point.at}::timestamptz,
      ${point.at}::timestamptz,
      ST_SetSRID(ST_MakePoint(${point.lon}, ${point.lat}), 4326)::geography,
      ${point.speedKmh}::real, 90, 80, true, 1
    )
    ON CONFLICT (device_id, device_time) DO NOTHING`;
}

beforeAll(async () => {
  const unit = await db.unit.findUnique({ where: { code: 'GN-NIA' }, select: { id: true } });
  if (!unit) throw new Error('Seed absent : lancer « pnpm db:seed ».');

  // Le véhicule est créé plutôt qu'emprunté au seed : y écrire des positions
  // ferait dépendre les tests de flotte de l'ordre d'exécution des fichiers.
  const vehicle = await db.vehicle.upsert({
    where: { callSign: CALL_SIGN },
    create: { callSign: CALL_SIGN, type: 'LEGER', unitId: unit.id },
    update: {},
    select: { id: true },
  });

  vehicleId = vehicle.id;
  window = { vehicleId, from: minute(-10), to: minute(60) };

  // Deux terminaux, affectés successivement au même véhicule. Ce détour est
  // obligatoire : `vehicle_id` n'est **jamais** repris de la ligne présentée, le
  // trigger `positions_resolve_vehicle` le dérive de l'affectation qui couvrait
  // `device_time` (SECURITY.md §2). Une insertion sans affectation laisserait
  // toutes les positions orphelines — et toutes les lectures vides.
  // Les préfixes de clé sont uniques en base (ils identifient un terminal avant
  // vérification du hash) : deux séries qui partagent leurs huit premiers
  // caractères seraient refusées.
  for (const [id, serial, keyPrefix] of [
    [DEVICE_A, 'ZZ-SERIAL-A', 'ZZTESTAA'],
    [DEVICE_B, 'ZZ-SERIAL-B', 'ZZTESTBB'],
  ] as const) {
    await db.device.upsert({
      where: { id },
      create: {
        id,
        serial,
        keyHash: 'sans objet : ce test n’authentifie aucun terminal',
        keyPrefix,
      },
      update: {},
    });
  }

  await db.deviceAssignment.deleteMany({ where: { vehicleId } });
  await db.deviceAssignment.createMany({
    data: [
      // Bascule au terminal B à la vingt-deuxième minute, au milieu de
      // l'immobilisation : la pagination doit franchir ce changement sans
      // perdre de point.
      { deviceId: DEVICE_A, vehicleId, startedAt: minute(-60), endedAt: minute(22) },
      { deviceId: DEVICE_B, vehicleId, startedAt: minute(22) },
    ],
  });

  await db.$executeRaw`SELECT "partitions"."ensure_positions_month"(${T0}::timestamptz)`;

  // Nettoyage **par terminal** et non par véhicule, avant comme après. Une
  // exécution interrompue avant l'affectation laisse des positions orphelines
  // (`vehicle_id` nul) qu'un `DELETE ... WHERE vehicle_id = ...` ne toucherait
  // pas ; l'`ON CONFLICT DO NOTHING` de l'insertion les conserverait alors, et
  // toutes les lectures resteraient vides sans que rien n'explique pourquoi.
  await clearPositions();

  for (const point of TRACE) await insert(point);
});

afterAll(async () => {
  await clearPositions();
  await db.deviceAssignment.deleteMany({ where: { vehicleId } });
  await db.vehicle.deleteMany({ where: { callSign: CALL_SIGN } });
  await db.device.deleteMany({ where: { id: { in: [DEVICE_A, DEVICE_B] } } });
  await disconnectDb();
});

describe('lecture paginée', () => {
  it('compte les points de la fenêtre', async () => {
    expect(await repository.count(window)).toBe(TRACE.length);
  });

  it('ferme la fenêtre aux deux bornes', async () => {
    const exact = await repository.count({ vehicleId, from: minute(0), to: minute(45) });
    const inner = await repository.count({ vehicleId, from: minute(1), to: minute(44) });

    expect(exact).toBe(TRACE.length);
    expect(inner).toBe(TRACE.length - 2);
  });

  it('rend les points en ordre chronologique, avec leurs coordonnées', async () => {
    const { rows } = await repository.page(window, 100, null);

    expect(rows).toHaveLength(TRACE.length);
    expect(rows[0]?.lat).toBeCloseTo(13.5, 6);
    expect(rows[0]?.lon).toBeCloseTo(2.0, 6);
    expect(rows[0]?.deviceTime.toISOString()).toBe(minute(0).toISOString());
    expect(rows.at(-1)?.lon).toBeCloseTo(2.05, 6);
  });

  it('conserve les colonnes de la trame', async () => {
    const { rows } = await repository.page(window, 1, null);

    expect(rows[0]).toMatchObject({ headingDeg: 90, batteryPct: 80, ignition: true, seq: 1 });
    expect(rows[0]?.speedKmh).toBeCloseTo(60, 3);
  });

  /**
   * Le cas qui justifie un curseur composite : le véhicule change de terminal
   * au milieu de la fenêtre. Un curseur portant le seul `device_time` resterait
   * correct ici, mais deviendrait faux dès que deux terminaux émettent au même
   * instant — ce qu'aucune contrainte n'interdit.
   */
  it('pagine sans doublon ni trou, à travers un changement de terminal', async () => {
    const collected: PositionRow[] = [];
    let cursor = null as Awaited<ReturnType<typeof repository.page>>['next'];

    for (let guard = 0; guard < 20; guard += 1) {
      const page = await repository.page(window, 3, cursor);
      collected.push(...page.rows);

      if (page.next === null) break;
      cursor = page.next;
    }

    const times = collected.map((row) => row.deviceTime.toISOString());

    expect(times).toEqual(TRACE.map((point) => point.at.toISOString()));
    expect(new Set(times).size).toBe(TRACE.length);
  });

  it("n'expose aucun point d'un autre véhicule", async () => {
    const other = await db.vehicle.findFirstOrThrow({
      where: { callSign: { not: CALL_SIGN } },
      select: { id: true },
    });

    expect(await repository.count({ ...window, vehicleId: other.id })).toBe(0);
  });
});

describe('statistiques (TASKS.md 3.3)', () => {
  it('mesure la distance en mètres, sur la trajectoire', async () => {
    const stats = await repository.stats(window);

    // 0,05° de longitude à 13,5° de latitude : 0,05 × 111 320 × cos(13,5°) ≈
    // 5 410 m. La tolérance couvre l'écart entre la sphère et l'ellipsoïde
    // WGS 84, pas une approximation de notre part.
    expect(stats.distanceM).toBeGreaterThan(5_300);
    expect(stats.distanceM).toBeLessThan(5_500);
  });

  it('rend les bornes, le compte et les vitesses', async () => {
    const stats = await repository.stats(window);

    expect(stats.pointCount).toBe(TRACE.length);
    expect(stats.firstAt?.toISOString()).toBe(minute(0).toISOString());
    expect(stats.lastAt?.toISOString()).toBe(minute(45).toISOString());
    expect(stats.maxSpeedKmh).toBeCloseTo(80, 3);
    expect(stats.avgSpeedKmh).toBeCloseTo(
      TRACE.reduce((sum, point) => sum + point.speedKmh, 0) / TRACE.length,
      2,
    );
  });

  it('rend une distance nulle et des vitesses absentes sur une fenêtre vide', async () => {
    const stats = await repository.stats({ vehicleId, from: minute(500), to: minute(600) });

    expect(stats).toMatchObject({
      pointCount: 0,
      distanceM: 0,
      avgSpeedKmh: null,
      maxSpeedKmh: null,
    });
  });

  /** Un seul point ne fait pas une ligne : `ST_MakeLine` rend un point, de longueur nulle. */
  it('rend une distance nulle sur un point isolé', async () => {
    const stats = await repository.stats({ vehicleId, from: minute(0), to: minute(0) });

    expect(stats.pointCount).toBe(1);
    expect(stats.distanceM).toBe(0);
  });
});

describe('détection des arrêts (PRD.md §2 F3)', () => {
  it('regroupe la tranche immobile en un seul arrêt', async () => {
    const stops = await repository.stops(window, 3, 10 * 60_000);

    expect(stops).toHaveLength(1);
    expect(stops[0]?.from.toISOString()).toBe(minute(15).toISOString());
    // Dernier point immobile, et non premier point en mouvement : l'instant du
    // redémarrage n'est pas connu.
    expect(stops[0]?.to.toISOString()).toBe(minute(35).toISOString());
    expect(stops[0]?.lat).toBeCloseTo(13.5, 6);
    expect(stops[0]?.lon).toBeCloseTo(2.03, 6);
  });

  it('écarte un arrêt trop court pour compter', async () => {
    // Le même arrêt, avec un seuil de durée porté à trente minutes : il ne dure
    // que vingt minutes et disparaît.
    expect(await repository.stops(window, 3, 30 * 60_000)).toEqual([]);
  });

  it('ne détecte aucun arrêt sous un seuil de vitesse nul', async () => {
    expect(await repository.stops(window, 0, 10 * 60_000)).toEqual([]);
  });
});

describe('simplification de trace (TASKS.md 3.2)', () => {
  it('conserve les points d’origine, horodatage et attributs compris', async () => {
    const simplified = await repository.simplified(window, 0.0001);

    expect(simplified.length).toBeGreaterThan(0);
    expect(simplified.length).toBeLessThanOrEqual(TRACE.length);

    const known = new Set(TRACE.map((point) => point.at.toISOString()));
    for (const row of simplified) {
      // Chaque point rendu est un point réel de la trace, pas un sommet inventé
      // par la simplification.
      expect(known.has(row.deviceTime.toISOString())).toBe(true);
      expect(row.headingDeg).toBe(90);
      expect(row.speedKmh).not.toBeNull();
    }
  });

  it('garde les extrémités de la trajectoire', async () => {
    const simplified = await repository.simplified(window, 0.0001);
    const times = simplified.map((row) => row.deviceTime.toISOString());

    // Douglas-Peucker ne déplace jamais les deux extrémités : les perdre
    // signifierait que la reconstruction par l'ordonnée M a échoué.
    expect(times).toContain(minute(0).toISOString());
    expect(times).toContain(minute(45).toISOString());
  });

  /**
   * Une tolérance grossière doit vraiment réduire la trace : ce test échouerait
   * si `simplified` se contentait de rendre tous les points, ce qui est
   * exactement le mode de défaillance silencieux à craindre — une jointure sur
   * l'ordonnée M trop permissive.
   */
  it('réduit effectivement le nombre de points quand la tolérance grossit', async () => {
    const rough = await repository.simplified(window, 0.5);

    expect(rough.length).toBeLessThan(TRACE.length);
    expect(rough.length).toBeGreaterThanOrEqual(2);
  });

  it('rend une trace vide sur une fenêtre sans point', async () => {
    expect(
      await repository.simplified({ vehicleId, from: minute(500), to: minute(600) }, 0.0001),
    ).toEqual([]);
  });
});

describe('parcours en flux pour l’export (TASKS.md 3.4)', () => {
  it('relit toute la fenêtre, tranche après tranche', async () => {
    const collected: string[] = [];

    // Tranche de deux : la trace en compte dix, donc cinq allers-retours et une
    // reprise de curseur à chaque fois.
    for await (const row of repository.stream(window, 2)) {
      collected.push(row.deviceTime.toISOString());
    }

    expect(collected).toEqual(TRACE.map((point) => point.at.toISOString()));
  });

  it('termine immédiatement sur une fenêtre vide', async () => {
    const collected: PositionRow[] = [];

    for await (const row of repository.stream(
      { vehicleId, from: minute(500), to: minute(600) },
      100,
    )) {
      collected.push(row);
    }

    expect(collected).toEqual([]);
  });

  /** Le cas limite du découpage : une tranche exactement égale au nombre de lignes. */
  it('ne boucle pas quand la tranche tombe juste', async () => {
    const collected: PositionRow[] = [];

    for await (const row of repository.stream(window, TRACE.length)) collected.push(row);

    expect(collected).toHaveLength(TRACE.length);
  });
});
