// Zones de géorepérage contre un vrai PostgreSQL (TASKS.md 3.5).
//
// Ce que le faux dépôt ne peut pas prouver, et qui est tout l'objet de la tâche :
//
//   - `ST_IsValid` refuse effectivement un polygone auto-intersecté, avec un
//     motif exploitable ;
//   - `ST_Buffer` sur une `geography` interprète le rayon en **mètres** — un
//     cercle de 3 km doit faire 3 km, pas 3 degrés ;
//   - le tracé enregistré se relit à l'identique par `ST_AsGeoJSON` ;
//   - une zone sans unité reste visible de toutes les unités.
//
// Prérequis : `pnpm db:up && pnpm db:deploy && pnpm db:seed`.

import { disconnectDb, getDb } from '@sentinel/db';
import type { PolygonGeometry } from '@sentinel/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  InvalidGeometry,
  createGeofencesRepository,
  parseShape,
} from '../src/modules/geofences/repository';
import { descendantUnitIds } from '../src/modules/scope/repository';
import { createUnitScopeResolver } from '../src/modules/scope/visible-units';
import type { UnitScope } from '../src/modules/scope/visible-units';

const db = getDb();
const repository = createGeofencesRepository();
const resolver = createUnitScopeResolver({ descendantUnitIds, ttlMs: 0 });

/** Préfixe des zones créées ici : elles sont retirées après chaque cas. */
const TEST_PREFIX = 'ZZ-ZONE ';

let CMD: string;
let NIA: string;
let TIL: string;
let author: string;

/** Carré d'environ 22 km de côté autour de Niamey. */
const SQUARE: PolygonGeometry = {
  type: 'Polygon',
  coordinates: [
    [
      [2.0, 13.4],
      [2.2, 13.4],
      [2.2, 13.6],
      [2.0, 13.6],
      [2.0, 13.4],
    ],
  ],
};

/** Nœud papillon : la forme canonique de l'auto-intersection. */
const BOWTIE: PolygonGeometry = {
  type: 'Polygon',
  coordinates: [
    [
      [2.0, 13.4],
      [2.2, 13.6],
      [2.2, 13.4],
      [2.0, 13.6],
      [2.0, 13.4],
    ],
  ],
};

async function scopeOf(
  role: 'OPERATEUR' | 'COMMANDANT' | 'ADMIN',
  unitId: string,
): Promise<UnitScope> {
  return resolver.visibleUnitIds({ role, unitId });
}

beforeAll(async () => {
  const units = await db.unit.findMany({
    where: { code: { in: ['GN-CMD', 'GN-NIA', 'GN-TIL'] } },
    select: { id: true, code: true },
  });

  const byCode = new Map(units.map((unit) => [unit.code, unit.id]));
  const cmd = byCode.get('GN-CMD');
  const nia = byCode.get('GN-NIA');
  const til = byCode.get('GN-TIL');
  if (!cmd || !nia || !til) throw new Error('Seed absent : lancer « pnpm db:seed ».');

  CMD = cmd;
  NIA = nia;
  TIL = til;

  // L'auteur est une clé étrangère réelle (`created_by` → `users`) : un
  // identifiant inventé ferait échouer l'insertion.
  const user = await db.user.findFirst({ where: { username: 'commandant' }, select: { id: true } });
  if (!user) throw new Error('Seed absent : compte « commandant » introuvable.');

  author = user.id;
});

afterEach(async () => {
  await db.geofence.deleteMany({ where: { name: { startsWith: TEST_PREFIX } } });
});

afterAll(async () => {
  await disconnectDb();
});

describe('validation du tracé par PostGIS', () => {
  it('accepte un polygone simple', async () => {
    const created = await repository.create({
      name: `${TEST_PREFIX}carré`,
      kind: 'AUTORISEE',
      unitId: NIA,
      createdById: author,
      shape: SQUARE,
    });

    expect(created.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(created.isActive).toBe(true);
  });

  /**
   * Le contrôle qu'exige la tâche 3.5. Sans lui, `ST_Contains` deviendrait
   * imprévisible sur cette zone : une alerte de sortie se déclencherait ou non
   * selon le côté par lequel le véhicule passe.
   */
  it('refuse un polygone auto-intersecté, avec son motif', async () => {
    await expect(
      repository.create({
        name: `${TEST_PREFIX}papillon`,
        kind: 'INTERDITE',
        unitId: NIA,
        createdById: author,
        shape: BOWTIE,
      }),
    ).rejects.toThrowError(InvalidGeometry);

    try {
      await repository.create({
        name: `${TEST_PREFIX}papillon`,
        kind: 'INTERDITE',
        unitId: NIA,
        createdById: author,
        shape: BOWTIE,
      });
    } catch (error) {
      expect((error as InvalidGeometry).reason).toContain('Self-intersection');
    }
  });

  it("n'écrit rien quand le tracé est refusé", async () => {
    await repository
      .create({
        name: `${TEST_PREFIX}papillon`,
        kind: 'INTERDITE',
        unitId: NIA,
        createdById: author,
        shape: BOWTIE,
      })
      .catch(() => undefined);

    expect(await db.geofence.count({ where: { name: `${TEST_PREFIX}papillon` } })).toBe(0);
  });

  it('refuse aussi un tracé invalide sur modification', async () => {
    const created = await repository.create({
      name: `${TEST_PREFIX}carré`,
      kind: 'AUTORISEE',
      unitId: NIA,
      createdById: author,
      shape: SQUARE,
    });

    await expect(repository.update(created.id, { shape: BOWTIE })).rejects.toThrowError(
      InvalidGeometry,
    );

    // La zone garde son tracé d'origine : le refus intervient avant l'écriture.
    const reread = await repository.find(created.id);
    expect(parseShape(reread!).coordinates[0]).toHaveLength(5);
  });
});

describe('relecture du tracé', () => {
  it('rend le polygone enregistré, sommet pour sommet', async () => {
    const created = await repository.create({
      name: `${TEST_PREFIX}carré`,
      kind: 'AUTORISEE',
      unitId: NIA,
      createdById: author,
      shape: SQUARE,
    });

    const shape = parseShape(created);

    expect(shape.type).toBe('Polygon');
    expect(shape.coordinates[0]).toEqual(SQUARE.coordinates[0]);
  });

  /**
   * Un carré de 0,2° × 0,2° à 13,5° de latitude : environ 22,2 km sur 21,6 km,
   * soit ≈ 480 km². La tolérance couvre l'écart entre la sphère et l'ellipsoïde,
   * pas une approximation de notre part.
   */
  it('calcule une surface en mètres carrés', async () => {
    const created = await repository.create({
      name: `${TEST_PREFIX}carré`,
      kind: 'AUTORISEE',
      unitId: NIA,
      createdById: author,
      shape: SQUARE,
    });

    expect(created.areaM2).toBeGreaterThan(460e6);
    expect(created.areaM2).toBeLessThan(500e6);
  });
});

describe('conversion d’un cercle en polygone (PRD.md §2 F5)', () => {
  it('rend un polygone, jamais un cercle', async () => {
    const created = await repository.create({
      name: `${TEST_PREFIX}cercle`,
      kind: 'POINT_DE_CONTROLE',
      unitId: TIL,
      createdById: author,
      shape: { type: 'Circle', center: [2.05, 13.7], radiusM: 3_000 },
    });

    const shape = parseShape(created);

    expect(shape.type).toBe('Polygon');
    // `ST_Buffer` approxime le disque par un polygone d'au moins quelques dizaines
    // de sommets.
    expect(shape.coordinates[0]?.length).toBeGreaterThan(8);
  });

  /**
   * Le point décisif : `ST_Buffer` sur une `geography` prend le rayon en mètres.
   * La même opération sur une `geometry` en 4326 le prendrait pour des degrés et
   * produirait une zone 100 000 fois trop grande — ce que la surface révèle
   * immédiatement.
   */
  it('interprète le rayon en mètres, pas en degrés', async () => {
    const created = await repository.create({
      name: `${TEST_PREFIX}cercle`,
      kind: 'POINT_DE_CONTROLE',
      unitId: TIL,
      createdById: author,
      shape: { type: 'Circle', center: [2.05, 13.7], radiusM: 3_000 },
    });

    // π × 3 000² ≈ 28,3 km². L'approximation polygonale reste sous le disque
    // exact, d'où la borne basse un peu plus généreuse.
    expect(created.areaM2).toBeGreaterThan(27e6);
    expect(created.areaM2).toBeLessThan(29e6);
  });

  it('reste un disque même loin de l’équateur', async () => {
    const created = await repository.create({
      name: `${TEST_PREFIX}cercle nord`,
      kind: 'SURVEILLANCE',
      unitId: TIL,
      createdById: author,
      shape: { type: 'Circle', center: [2.05, 60], radiusM: 3_000 },
    });

    // Une conversion en degrés donnerait une ellipse d'autant plus aplatie qu'on
    // monte en latitude : la surface s'écarterait alors nettement de π r².
    expect(created.areaM2).toBeGreaterThan(27e6);
    expect(created.areaM2).toBeLessThan(29e6);
  });
});

describe('portée par unité', () => {
  it('ne rend à Niamey que ses zones et les zones globales', async () => {
    await repository.create({
      name: `${TEST_PREFIX}Niamey`,
      kind: 'AUTORISEE',
      unitId: NIA,
      createdById: author,
      shape: SQUARE,
    });
    await repository.create({
      name: `${TEST_PREFIX}Tillabéri`,
      kind: 'AUTORISEE',
      unitId: TIL,
      createdById: author,
      shape: SQUARE,
    });
    await repository.create({
      name: `${TEST_PREFIX}globale`,
      kind: 'INTERDITE',
      unitId: null,
      createdById: author,
      shape: SQUARE,
    });

    const rows = await repository.list(await scopeOf('OPERATEUR', NIA), { includeInactive: true });
    const names = rows.filter((row) => row.name.startsWith(TEST_PREFIX)).map((row) => row.name);

    expect(names.sort()).toEqual([`${TEST_PREFIX}Niamey`, `${TEST_PREFIX}globale`].sort());
  });

  it('rend au commandant du groupement les zones des deux compagnies', async () => {
    await repository.create({
      name: `${TEST_PREFIX}Niamey`,
      kind: 'AUTORISEE',
      unitId: NIA,
      createdById: author,
      shape: SQUARE,
    });
    await repository.create({
      name: `${TEST_PREFIX}Tillabéri`,
      kind: 'AUTORISEE',
      unitId: TIL,
      createdById: author,
      shape: SQUARE,
    });

    const rows = await repository.list(await scopeOf('COMMANDANT', CMD), { includeInactive: true });
    const units = new Set(
      rows.filter((row) => row.name.startsWith(TEST_PREFIX)).map((row) => row.unitId),
    );

    expect(units).toEqual(new Set([NIA, TIL]));
  });

  it('sait filtrer par type et par état', async () => {
    const created = await repository.create({
      name: `${TEST_PREFIX}désactivée`,
      kind: 'SURVEILLANCE',
      unitId: NIA,
      createdById: author,
      shape: SQUARE,
    });
    await repository.update(created.id, { isActive: false });

    const scope = await scopeOf('ADMIN', CMD);
    const actives = await repository.list(scope, { includeInactive: false });
    const all = await repository.list(scope, { includeInactive: true, kind: 'SURVEILLANCE' });

    expect(actives.map((row) => row.id)).not.toContain(created.id);
    expect(all.map((row) => row.id)).toContain(created.id);
  });
});

describe('modification et suppression', () => {
  it('ne touche que les colonnes présentes dans la requête', async () => {
    const created = await repository.create({
      name: `${TEST_PREFIX}carré`,
      kind: 'AUTORISEE',
      unitId: NIA,
      createdById: author,
      shape: SQUARE,
    });

    const updated = await repository.update(created.id, { name: `${TEST_PREFIX}renommée` });

    expect(updated?.name).toBe(`${TEST_PREFIX}renommée`);
    expect(updated?.kind).toBe('AUTORISEE');
    expect(updated?.isActive).toBe(true);
    expect(parseShape(updated!).coordinates[0]).toEqual(SQUARE.coordinates[0]);
  });

  it('remplace le tracé quand un nouveau est fourni', async () => {
    const created = await repository.create({
      name: `${TEST_PREFIX}carré`,
      kind: 'AUTORISEE',
      unitId: NIA,
      createdById: author,
      shape: SQUARE,
    });

    const updated = await repository.update(created.id, {
      shape: { type: 'Circle', center: [2.1, 13.5], radiusM: 1_000 },
    });

    expect(updated?.areaM2).toBeLessThan(4e6);
  });

  it('rend null sur une zone inexistante', async () => {
    expect(
      await repository.update('00000000-0000-4000-8000-000000000000', { name: 'x' }),
    ).toBeNull();
    expect(await repository.remove('00000000-0000-4000-8000-000000000000')).toBe(false);
  });

  it('supprime la zone', async () => {
    const created = await repository.create({
      name: `${TEST_PREFIX}carré`,
      kind: 'AUTORISEE',
      unitId: NIA,
      createdById: author,
      shape: SQUARE,
    });

    expect(await repository.remove(created.id)).toBe(true);
    expect(await repository.find(created.id)).toBeNull();
  });
});
