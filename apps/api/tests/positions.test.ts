// `GET /positions`, `/positions/stats`, `/positions/export` (TASKS.md 3.2 à 3.4
// et 3.9).
//
// La matrice du critère de sortie, route par route : cas nominal, 401, 403, 422.
// S'y ajoutent les deux cas qui font l'intérêt de ces routes — la 404 sur un
// véhicule d'une autre unité, et la trace d'audit — ainsi que le contenu réel des
// trois formats d'export, qu'un test de forme ne dirait pas.
//
// Le SQL est remplacé par un dépôt en mémoire : la simplification PostGIS, la
// distance géodésique et la détection d'arrêts sont éprouvées contre la vraie
// base dans `positions.db.test.ts`.

import type { AuditRecord } from '../src/modules/audit/writer';
import { positionsPageSchema, positionsStatsSchema } from '@sentinel/shared';
import type { PositionsPage, PositionsStats } from '@sentinel/shared';
import request from 'supertest';
import type { Response } from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';

import { bodyOf, buildHarness, errorBody, NIA, TIL } from './helpers/build-app';
import type { Harness } from './helpers/build-app';
import {
  createFakeFleetRepository,
  createFakePositionsRepository,
} from './helpers/fake-repositories';
import type { FakePosition } from './helpers/fake-repositories';
import { NIAMEY_VEHICLE, NOW, TILLABERI_VEHICLE, UNKNOWN_ID } from './helpers/fixtures';

/** Laisse la boucle d'événements écrire la trace, détachée de la réponse. */
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

const pageOf = (response: Response): PositionsPage => bodyOf(response);
const statsOf = (response: Response): PositionsStats => bodyOf(response);

const at = (minutesBeforeNow: number): string =>
  new Date(Date.parse(NOW) - minutesBeforeNow * 60_000).toISOString();

/**
 * Trace de référence : six points sur la dernière demi-heure, un plus ancien.
 *
 * Le point de trois heures sert la vérification de la fenêtre par défaut : il ne
 * doit apparaître qu'avec un `from` explicite.
 */
const TRACE: FakePosition[] = [
  { vehicleId: NIAMEY_VEHICLE.id, deviceTime: at(180), lat: 13.4, lon: 2.0, speedKmh: 50 },
  { vehicleId: NIAMEY_VEHICLE.id, deviceTime: at(30), lat: 13.5, lon: 2.1, speedKmh: 40 },
  { vehicleId: NIAMEY_VEHICLE.id, deviceTime: at(25), lat: 13.51, lon: 2.11, speedKmh: 1 },
  { vehicleId: NIAMEY_VEHICLE.id, deviceTime: at(20), lat: 13.51, lon: 2.11, speedKmh: 0 },
  { vehicleId: NIAMEY_VEHICLE.id, deviceTime: at(10), lat: 13.512, lon: 2.112, speedKmh: 2 },
  { vehicleId: NIAMEY_VEHICLE.id, deviceTime: at(5), lat: 13.52, lon: 2.13, speedKmh: 60 },
  // Une position de Tillabéri : elle ne doit jamais apparaître dans une réponse
  // adressée à Niamey, même si l'appelant en connaît l'identifiant.
  { vehicleId: TILLABERI_VEHICLE.id, deviceTime: at(5), lat: 14.2, lon: 1.4, speedKmh: 70 },
];

let harness: Harness;

function build(positions: FakePosition[] = TRACE): Harness {
  return buildHarness({
    decoyHash: 'sans objet : aucun test de ce fichier ne se connecte',
    users: [],
    fleet: createFakeFleetRepository([]),
    positions: createFakePositionsRepository(positions),
  });
}

beforeEach(() => {
  harness = build();
});

type Actor = 'ADMIN' | 'COMMANDANT' | 'OPERATEUR' | 'ANALYSTE' | 'TERMINAL';

async function get(
  path: string,
  actor: Actor = 'OPERATEUR',
  unitId: string = NIA,
): Promise<Response> {
  const token = await harness.tokenFor({ role: actor, unitId });

  return request(harness.app).get(path).set('Authorization', `Bearer ${token}`);
}

const trace = (path: string, vehicleId = NIAMEY_VEHICLE.id): string =>
  `${path}?vehicleId=${vehicleId}`;

const records = (): AuditRecord[] => harness.audit.mock.calls.map(([record]) => record);

describe('GET /positions — accès', () => {
  it('refuse une requête sans jeton', async () => {
    const response = await request(harness.app).get(trace('/positions'));

    expect(response.status).toBe(401);
    expect(errorBody(response).code).toBe('UNAUTHENTICATED');
  });

  it('refuse un compte machine', async () => {
    const response = await get(trace('/positions'), 'TERMINAL');

    expect(response.status).toBe(403);
    expect(errorBody(response).code).toBe('FORBIDDEN');
  });

  /**
   * L'`ANALYSTE` n'a pas le temps réel mais a l'historique (PRD.md §1) : c'est
   * exactement l'inverse de `GET /fleet/snapshot`, et c'est ce couple de tests
   * qui donne un sens à la séparation des ressources `position` et `history`.
   */
  it("ouvre l'historique à l'analyste, à qui l'instantané est fermé", async () => {
    const history = await get(trace('/positions'), 'ANALYSTE');
    const snapshot = await request(harness.app)
      .get('/fleet/snapshot')
      .set('Authorization', `Bearer ${await harness.tokenFor({ role: 'ANALYSTE', unitId: NIA })}`);

    expect(history.status).toBe(200);
    expect(snapshot.status).toBe(403);
  });
});

describe('GET /positions — validation', () => {
  it('exige un véhicule', async () => {
    const response = await get('/positions');

    expect(response.status).toBe(422);
    expect(errorBody(response).code).toBe('VALIDATION_FAILED');
  });

  it("refuse un identifiant de véhicule qui n'est pas un UUID", async () => {
    expect((await get('/positions?vehicleId=NIA-01')).status).toBe(422);
  });

  it('refuse une fenêtre inversée', async () => {
    const response = await get(
      `${trace('/positions')}&from=2026-08-12T10:00:00Z&to=2026-08-12T09:00:00Z`,
    );

    expect(response.status).toBe(422);
    expect(errorBody(response).details).toEqual([
      { path: 'from', message: 'fenêtre temporelle inversée' },
    ]);
  });

  it('refuse une limite hors bornes', async () => {
    expect((await get(`${trace('/positions')}&limit=0`)).status).toBe(422);
    expect((await get(`${trace('/positions')}&limit=5001`)).status).toBe(422);
  });

  /**
   * Un paramètre inconnu est refusé, pas ignoré : `?form=...` au lieu de
   * `?from=...` rendrait sinon la fenêtre par défaut sans rien signaler, et
   * l'opérateur conclurait que le véhicule n'a pas bougé.
   */
  it('refuse un paramètre inconnu', async () => {
    expect((await get(`${trace('/positions')}&form=2026-08-12T09:00:00Z`)).status).toBe(422);
  });

  it('refuse un curseur illisible', async () => {
    const response = await get(`${trace('/positions')}&cursor=pas-un-curseur`);

    expect(response.status).toBe(422);
    expect(errorBody(response).details).toEqual([{ path: 'cursor', message: 'curseur illisible' }]);
  });
});

describe('GET /positions — cloisonnement', () => {
  /**
   * La tentative de contournement par identifiant direct : un opérateur de
   * Niamey demande la trace d'un véhicule de Tillabéri. La réponse est 404 et
   * non 403 — un « interdit » confirmerait l'existence du véhicule.
   */
  it("rend 404 sur un véhicule d'une autre unité", async () => {
    const response = await get(trace('/positions', TILLABERI_VEHICLE.id), 'OPERATEUR', NIA);

    expect(response.status).toBe(404);
    expect(errorBody(response).code).toBe('NOT_FOUND');
  });

  it('rend la même 404 sur un véhicule inexistant', async () => {
    const unknown = await get(trace('/positions', UNKNOWN_ID));
    const foreign = await get(trace('/positions', TILLABERI_VEHICLE.id));

    expect(unknown.status).toBe(404);
    expect(errorBody(unknown)).toEqual(errorBody(foreign));
  });

  it('laisse le commandant du groupement lire les deux unités', async () => {
    const niamey = await get(
      trace('/positions'),
      'COMMANDANT',
      '11111111-1111-4111-8111-111111111111',
    );
    const tillaberi = await get(
      trace('/positions', TILLABERI_VEHICLE.id),
      'COMMANDANT',
      '11111111-1111-4111-8111-111111111111',
    );

    expect(niamey.status).toBe(200);
    expect(tillaberi.status).toBe(200);
  });

  it("n'inclut jamais un point d'un autre véhicule", async () => {
    const response = await get(trace('/positions', TILLABERI_VEHICLE.id), 'OPERATEUR', TIL);

    expect(pageOf(response).points).toHaveLength(1);
    expect(pageOf(response).points[0]?.lat).toBeCloseTo(14.2, 6);
  });
});

describe('GET /positions — fenêtre et pagination', () => {
  /** PRD.md §2 F2 : la carte affiche « la trace de la dernière heure ». */
  it('retient la dernière heure par défaut', async () => {
    const response = await get(trace('/positions'));

    expect(pageOf(response).points).toHaveLength(5);
    expect(pageOf(response).from).toBe(at(60));
    expect(pageOf(response).to).toBe(NOW);
  });

  it('élargit la fenêtre sur demande', async () => {
    const response = await get(`${trace('/positions')}&from=${at(240)}`);

    expect(pageOf(response).points).toHaveLength(6);
    expect(pageOf(response).totalCount).toBe(6);
  });

  it('rend les points par ordre chronologique', async () => {
    const times = pageOf(await get(trace('/positions'))).points.map((point) => point.deviceTime);

    expect([...times]).toEqual([...times].sort());
  });

  it('conserve toutes les colonnes de la trame', async () => {
    const point = pageOf(await get(trace('/positions'))).points[0];

    expect(point).toMatchObject({
      deviceTime: at(30),
      serverTime: at(30),
      lat: 13.5,
      lon: 2.1,
      speedKmh: 40,
    });
    expect(point).toHaveProperty('hdop', null);
    expect(point).toHaveProperty('seq', null);
  });

  /**
   * Le curseur doit rendre exactement la suite : ni doublon, ni trou. C'est ce
   * qu'un `OFFSET` ne garantirait pas, la trace continuant de se remplir pendant
   * la lecture (trames différées).
   */
  it('pagine sans doublon ni trou', async () => {
    const first = pageOf(await get(`${trace('/positions')}&limit=2`));
    expect(first.points).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();
    expect(first.totalCount).toBe(5);

    const second = pageOf(
      await get(
        `${trace('/positions')}&limit=2&cursor=${encodeURIComponent(first.nextCursor ?? '')}`,
      ),
    );
    const third = pageOf(
      await get(
        `${trace('/positions')}&limit=2&cursor=${encodeURIComponent(second.nextCursor ?? '')}`,
      ),
    );

    const all = [...first.points, ...second.points, ...third.points].map(
      (point) => point.deviceTime,
    );

    expect(all).toEqual([at(30), at(25), at(20), at(10), at(5)]);
    expect(third.nextCursor).toBeNull();
  });

  it('rend une page vide sans curseur sur une fenêtre sans point', async () => {
    const response = await get(`${trace('/positions')}&from=${at(1_000)}&to=${at(900)}`);

    expect(pageOf(response).points).toEqual([]);
    expect(pageOf(response).totalCount).toBe(0);
    expect(pageOf(response).nextCursor).toBeNull();
  });
});

describe('GET /positions — simplification', () => {
  /** Sous le seuil, simplifier ne gagnerait rien et déplacerait les sommets. */
  it('ne simplifie pas une trace courte, et le dit', async () => {
    const response = await get(`${trace('/positions')}&simplify=true`);

    expect(pageOf(response).simplified).toBe(false);
    expect(pageOf(response).points).toHaveLength(5);
  });

  it('rend une réponse conforme au schéma que le rejeu applique', async () => {
    /*
     * Le contrat vu du poste (TASKS.md 7.10).
     *
     * `apps/web` valide cette réponse par `positionsPageSchema` avant de
     * construire la trace du rejeu : un horodatage illisible ou une latitude
     * arrivée en chaîne y deviennent une erreur, pas un marqueur qui disparaît
     * au milieu d'une lecture. C'est le seul endroit où les deux côtés de la
     * frontière se rencontrent.
     */
    const response = await get(`${trace('/positions')}&simplify=true`);

    expect(positionsPageSchema.safeParse(bodyOf(response)).success).toBe(true);
  });

  it('refuse une valeur de simplify non booléenne', async () => {
    expect((await get(`${trace('/positions')}&simplify=peut-etre`)).status).toBe(422);
  });

  it("n'active rien pour simplify=false, même sur une trace longue", async () => {
    harness = build(longTrace());

    const response = await get(`${trace('/positions')}&simplify=false&from=${at(6_000)}&limit=10`);

    expect(pageOf(response).simplified).toBe(false);
    expect(pageOf(response).points).toHaveLength(10);
  });

  /**
   * Au-delà de 5 000 points (PRD.md §2 F3), la trace entière est rendue
   * simplifiée et sans curseur : découper une trace simplifiée en pages n'aurait
   * aucun sens, la simplification portant sur la trajectoire complète.
   */
  it('simplifie au-delà du seuil et rend la fenêtre entière', async () => {
    harness = build(longTrace());

    const response = await get(`${trace('/positions')}&simplify=true&from=${at(6_000)}`);

    expect(pageOf(response).simplified).toBe(true);
    expect(pageOf(response).nextCursor).toBeNull();
    expect(pageOf(response).totalCount).toBe(5_001);
    // Le faux dépôt garde un point sur deux ; ce qui importe ici est que la
    // réponse rende la trace réduite, pas la première page.
    expect(pageOf(response).points.length).toBe(2_501);
  });
});

/** 5 001 points, un par minute : juste au-dessus du seuil de simplification. */
function longTrace(): FakePosition[] {
  return Array.from({ length: 5_001 }, (_unused, index) => ({
    vehicleId: NIAMEY_VEHICLE.id,
    deviceTime: at(5_001 - index),
    lat: 13.5 + index / 100_000,
    lon: 2.1 + index / 100_000,
    speedKmh: 50,
  }));
}

describe('GET /positions/stats', () => {
  it('refuse une requête sans jeton', async () => {
    expect((await request(harness.app).get(trace('/positions/stats'))).status).toBe(401);
  });

  it('refuse un compte machine', async () => {
    expect((await get(trace('/positions/stats'), 'TERMINAL')).status).toBe(403);
  });

  it('refuse une fenêtre inversée', async () => {
    const response = await get(
      `${trace('/positions/stats')}&from=2026-08-12T10:00:00Z&to=2026-08-12T09:00:00Z`,
    );

    expect(response.status).toBe(422);
  });

  it("rend 404 sur un véhicule d'une autre unité", async () => {
    expect((await get(trace('/positions/stats', TILLABERI_VEHICLE.id))).status).toBe(404);
  });

  it('rend une réponse conforme au schéma que le panneau applique', async () => {
    /*
     * Le contrat vu du poste (TASKS.md 7.11).
     *
     * `apps/web` valide cette réponse par `positionsStatsSchema` avant
     * d'afficher un kilométrage. Les vitesses y sont **nullables** des deux
     * côtés : une fenêtre sans trame n'a ni moyenne ni maximum, et rendre zéro
     * ferait lire « véhicule à l'arrêt » là où il faut lire « rien de mesuré ».
     */
    const response = await get(trace('/positions/stats'));

    expect(positionsStatsSchema.safeParse(bodyOf(response)).success).toBe(true);
  });

  it('rend les bornes, le nombre de points et les vitesses', async () => {
    const stats = statsOf(await get(trace('/positions/stats')));

    expect(stats).toMatchObject({
      vehicleId: NIAMEY_VEHICLE.id,
      pointCount: 5,
      firstAt: at(30),
      lastAt: at(5),
      maxSpeedKmh: 60,
    });
    expect(stats.avgSpeedKmh).toBeCloseTo((40 + 1 + 0 + 2 + 60) / 5, 6);
  });

  /**
   * Le temps en mouvement se déduit de la période **couverte par les données**,
   * jamais de la fenêtre demandée : une fenêtre de 24 h contenant une heure de
   * trace ne place pas le véhicule à l'arrêt les vingt-trois autres — on ne sait
   * rien de cette période.
   */
  it('déduit le temps en mouvement de la période couverte, pas de la fenêtre', async () => {
    const stats = statsOf(await get(`${trace('/positions/stats')}&from=${at(1_440)}`));

    const coveredMs = Date.parse(at(5)) - Date.parse(at(180));
    expect(stats.stoppedMs + stats.movingMs).toBe(coveredMs);
  });

  it('rend les arrêts détectés avec leur durée', async () => {
    const stats = statsOf(await get(trace('/positions/stats')));

    expect(stats.stops).toHaveLength(1);
    expect(stats.stops[0]).toMatchObject({ from: at(25), to: at(10) });
    expect(stats.stops[0]?.durationMs).toBe(15 * 60_000);
    expect(stats.stoppedMs).toBe(15 * 60_000);
  });

  it('rend des statistiques nulles sur une fenêtre sans point', async () => {
    const stats = statsOf(
      await get(`${trace('/positions/stats')}&from=${at(1_000)}&to=${at(900)}`),
    );

    expect(stats).toMatchObject({
      pointCount: 0,
      firstAt: null,
      lastAt: null,
      distanceM: 0,
      avgSpeedKmh: null,
      maxSpeedKmh: null,
      stoppedMs: 0,
      movingMs: 0,
    });
    expect(stats.stops).toEqual([]);
  });
});

describe('GET /positions/export', () => {
  it('refuse une requête sans jeton', async () => {
    expect((await request(harness.app).get(trace('/positions/export'))).status).toBe(401);
  });

  it('refuse un compte machine', async () => {
    expect((await get(trace('/positions/export'), 'TERMINAL')).status).toBe(403);
  });

  it('refuse un format inconnu', async () => {
    const response = await get(`${trace('/positions/export')}&format=xlsx`);

    expect(response.status).toBe(422);
    expect(errorBody(response).code).toBe('VALIDATION_FAILED');
  });

  it("rend 404 sur un véhicule d'une autre unité", async () => {
    expect((await get(trace('/positions/export', TILLABERI_VEHICLE.id))).status).toBe(404);
  });

  it('rend du GeoJSON valide par défaut, un point par position', async () => {
    const response = await get(trace('/positions/export'));

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('application/geo+json');
    expect(response.headers['content-disposition']).toContain(
      'attachment; filename="sentinel-NIA-01-',
    );

    const collection = JSON.parse(response.text) as {
      type: string;
      properties: { callSign: string };
      features: {
        geometry: { coordinates: [number, number] };
        properties: { deviceTime: string };
      }[];
    };

    expect(collection.type).toBe('FeatureCollection');
    expect(collection.properties.callSign).toBe('NIA-01');
    expect(collection.features).toHaveLength(5);
    // GeoJSON ordonne les coordonnées en longitude, latitude (RFC 7946 §3.1.1).
    expect(collection.features[0]?.geometry.coordinates).toEqual([2.1, 13.5]);
    expect(collection.features[0]?.properties.deviceTime).toBe(at(30));
  });

  it('rend un CSV avec en-tête et une ligne par position', async () => {
    const response = await get(`${trace('/positions/export')}&format=csv`);

    expect(response.headers['content-type']).toContain('text/csv');

    const lines = response.text.trim().split('\r\n');
    expect(lines[0]).toBe(
      'deviceTime,serverTime,lat,lon,speedKmh,headingDeg,hdop,batteryPct,ignition,seq',
    );
    expect(lines).toHaveLength(6);
    expect(lines[1]).toContain(`${at(30)},${at(30)},13.5,2.1,40`);
  });

  /** Le KML est destiné à Google Earth : un `gx:Track` porte le temps. */
  it('rend un KML dont la piste alterne instants et coordonnées', async () => {
    const response = await get(`${trace('/positions/export')}&format=kml`);

    expect(response.headers['content-type']).toContain('vnd.google-earth.kml+xml');
    expect(response.text).toContain('<gx:Track>');
    expect(response.text.match(/<when>/g)).toHaveLength(5);
    expect(response.text.match(/<gx:coord>/g)).toHaveLength(5);
    expect(response.text).toContain(`<when>${at(30)}</when>`);
    expect(response.text.trimEnd().endsWith('</kml>')).toBe(true);
  });

  it("n'exporte rien d'autre que la fenêtre demandée", async () => {
    const response = await get(`${trace('/positions/export')}&format=csv&from=${at(12)}`);

    expect(response.text.trim().split('\r\n')).toHaveLength(3);
  });
});

describe('journal d’audit (SECURITY.md §5 et §6)', () => {
  it('consigne une consultation d’historique avec sa fenêtre effective', async () => {
    await get(trace('/positions'));
    await settle();

    expect(records()).toHaveLength(1);
    expect(records()[0]).toMatchObject({
      action: 'VIEW_HISTORY',
      targetType: 'vehicle',
      targetId: NIAMEY_VEHICLE.id,
      metadata: { vehicleId: NIAMEY_VEHICLE.id, from: at(60), to: NOW, mode: 'exact' },
    });
  });

  it('consigne aussi la consultation des statistiques', async () => {
    await get(trace('/positions/stats'));
    await settle();

    expect(records()[0]).toMatchObject({
      action: 'VIEW_HISTORY',
      metadata: { mode: 'statistiques' },
    });
  });

  /** SECURITY.md §5 : « qui, quoi, quelle période, quel format ». */
  it('consigne un export avec son format et son volume', async () => {
    await get(`${trace('/positions/export')}&format=kml`);
    await settle();

    expect(records()).toHaveLength(1);
    expect(records()[0]).toMatchObject({
      action: 'EXPORT_HISTORY',
      targetType: 'vehicle',
      targetId: NIAMEY_VEHICLE.id,
      metadata: { format: 'kml', rows: 5, outcome: 'complet', from: at(60), to: NOW },
    });
  });

  it('ne consigne aucune position ni aucun indicatif', async () => {
    await get(`${trace('/positions/export')}&format=csv`);
    await settle();

    const serialized = JSON.stringify(records()[0]);
    expect(serialized).not.toContain('13.5');
    expect(serialized).not.toContain('NIA-01');
  });

  /**
   * Un refus n'est pas une consultation. Le consigner comme telle rendrait le
   * journal inutilisable le jour où il faut établir qui a réellement lu quoi.
   */
  it("n'écrit rien quand la requête est refusée", async () => {
    await get(trace('/positions', TILLABERI_VEHICLE.id));
    await get(trace('/positions'), 'TERMINAL');
    await get('/positions');
    await settle();

    expect(records()).toEqual([]);
  });
});
