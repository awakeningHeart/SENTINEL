// Portée par unité contre un vrai PostgreSQL (TASKS.md 2.4 et 2.7).
//
// La descente d'arbre est écrite en SQL récursif : la vérifier contre une
// fausse implémentation ne prouverait rien du SQL. Ce fichier l'exécute
// réellement, sur l'arborescence du seed — GN-CMD portant GN-NIA et GN-TIL —
// puis pousse deux cas que le seed ne contient pas : une profondeur de trois
// niveaux, et un cycle.
//
// Prérequis : `pnpm db:up && pnpm db:deploy && pnpm db:seed`.

import { disconnectDb, getDb } from '@sentinel/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { HttpError } from '../src/http/errors';
import { assertUnitVisible } from '../src/middleware/require-permission';
import { descendantUnitIds } from '../src/modules/scope/repository';
import { createUnitScopeResolver, unitScopeFilter } from '../src/modules/scope/visible-units';

const db = getDb();

/** Sans mémorisation : chaque cas doit voir l'état réel de la base. */
const resolver = createUnitScopeResolver({ descendantUnitIds, ttlMs: 0 });

let CMD: string;
let NIA: string;
let TIL: string;

/**
 * Préfixe des unités créées par ce fichier.
 *
 * Chaque cas retire les siennes avant de rendre la main : une unité de test
 * laissée en place changerait la portée attendue par les cas suivants, et le
 * diagnostic — « le commandant voit une unité de trop » — pointerait vers le
 * code plutôt que vers le test.
 */
const TEST_PREFIX = 'TEST-';

beforeAll(async () => {
  const units = await db.unit.findMany({
    where: { code: { in: ['GN-CMD', 'GN-NIA', 'GN-TIL'] } },
    select: { id: true, code: true },
  });

  const byCode = new Map(units.map((unit) => [unit.code, unit.id]));
  const cmd = byCode.get('GN-CMD');
  const nia = byCode.get('GN-NIA');
  const til = byCode.get('GN-TIL');

  if (!cmd || !nia || !til) {
    throw new Error("Seed absent : lancer « pnpm db:seed » avant les tests d'intégration.");
  }

  CMD = cmd;
  NIA = nia;
  TIL = til;
});

afterAll(async () => {
  // Filet de sécurité : un cas interrompu en cours de route ne doit pas
  // laisser d'unité derrière lui. Les rattachements sont défaits d'abord,
  // `onDelete: Restrict` refusant de retirer une unité qui porte un enfant.
  await db.unit.updateMany({
    where: { code: { startsWith: TEST_PREFIX } },
    data: { parentId: null },
  });
  await db.unit.deleteMany({ where: { code: { startsWith: TEST_PREFIX } } });

  await disconnectDb();
});

describe("descente récursive de l'arborescence", () => {
  it("rend l'unité racine et toutes ses sous-unités", async () => {
    const ids = await descendantUnitIds(CMD);

    expect([...ids].sort()).toEqual([CMD, NIA, TIL].sort());
  });

  it("ne remonte pas vers l'unité parente", async () => {
    const ids = await descendantUnitIds(NIA);

    expect(ids).toEqual([NIA]);
  });

  it('rend une liste vide pour une unité inexistante', async () => {
    expect(await descendantUnitIds('00000000-0000-4000-8000-000000000000')).toEqual([]);
  });

  /**
   * Le seed n'a que deux niveaux : une descente qui s'arrêterait au premier
   * enfant y passerait inaperçue. On en ajoute un troisième pour l'occasion.
   */
  it('descend au-delà du deuxième niveau', async () => {
    const peloton = await db.unit.create({
      data: { code: `${TEST_PREFIX}PEL-1`, name: 'Peloton de test', parentId: NIA },
      select: { id: true },
    });

    try {
      expect(await descendantUnitIds(CMD)).toContain(peloton.id);
      expect(await descendantUnitIds(NIA)).toContain(peloton.id);
      // Toujours pas de remontée : le peloton ne voit pas sa compagnie.
      expect(await descendantUnitIds(peloton.id)).toEqual([peloton.id]);
    } finally {
      await db.unit.delete({ where: { id: peloton.id } });
    }
  });

  /**
   * Le schéma n'interdit pas qu'une unité devienne l'ancêtre de son propre
   * ancêtre — une écriture maladroite en administration suffit. Sur un
   * `UNION ALL`, la récursion tournerait alors jusqu'à épuiser la mémoire du
   * serveur ; le `UNION` déduplique et la fait terminer.
   */
  it('termine sur un cycle dans la hiérarchie', async () => {
    const a = await db.unit.create({
      data: { code: `${TEST_PREFIX}CYCLE-A`, name: 'Cycle A' },
      select: { id: true },
    });
    const b = await db.unit.create({
      data: { code: `${TEST_PREFIX}CYCLE-B`, name: 'Cycle B', parentId: a.id },
      select: { id: true },
    });

    await db.unit.update({ where: { id: a.id }, data: { parentId: b.id } });

    try {
      const ids = await descendantUnitIds(a.id);
      expect([...ids].sort()).toEqual([a.id, b.id].sort());
    } finally {
      // Le cycle est rompu avant la suppression : `onDelete: Restrict`
      // refuserait de retirer une unité qui porte encore un enfant.
      await db.unit.update({ where: { id: a.id }, data: { parentId: null } });
      await db.unit.update({ where: { id: b.id }, data: { parentId: null } });
      await db.unit.delete({ where: { id: b.id } });
      await db.unit.delete({ where: { id: a.id } });
    }
  });
});

describe('visibleUnitIds sur les données du seed', () => {
  it('limite un opérateur de Niamey à sa compagnie', async () => {
    const scope = await resolver.visibleUnitIds({ role: 'OPERATEUR', unitId: NIA });

    expect(scope).toEqual({ all: false, unitIds: [NIA] });
  });

  it('donne au commandant du groupement les trois unités', async () => {
    const scope = await resolver.visibleUnitIds({ role: 'COMMANDANT', unitId: CMD });

    expect(scope.all).toBe(false);
    expect(scope.all === false && [...scope.unitIds].sort()).toEqual([CMD, NIA, TIL].sort());
  });
});

/**
 * Le critère de sortie de la phase 2, avec de vraies lignes : « un OPERATEUR
 * de l'unité A ne peut lire aucune donnée de l'unité B, y compris par
 * identifiant direct ».
 */
describe('cloisonnement des données réelles', () => {
  it('ne rend à Niamey que les véhicules de Niamey', async () => {
    const scope = await resolver.visibleUnitIds({ role: 'OPERATEUR', unitId: NIA });

    const vehicles = await db.vehicle.findMany({
      where: unitScopeFilter(scope),
      select: { callSign: true, unitId: true },
    });

    expect(vehicles.length).toBeGreaterThan(0);
    for (const vehicle of vehicles) {
      expect(vehicle.unitId).toBe(NIA);
      expect(vehicle.callSign.startsWith('NIA-')).toBe(true);
    }
  });

  it('ne laisse aucun véhicule de Tillabéri passer le filtre', async () => {
    const scope = await resolver.visibleUnitIds({ role: 'OPERATEUR', unitId: NIA });

    const tillaberi = await db.vehicle.findFirst({ where: { unitId: TIL }, select: { id: true } });
    expect(tillaberi).not.toBeNull();

    // La tentative la plus directe : demander explicitement l'identifiant
    // d'un véhicule d'une autre unité, en réutilisant le filtre de portée.
    const found = await db.vehicle.findFirst({
      where: { id: tillaberi?.id, ...unitScopeFilter(scope) },
    });

    expect(found).toBeNull();
  });

  it('transforme une lecture par clé primaire hors portée en 404', async () => {
    const scope = await resolver.visibleUnitIds({ role: 'OPERATEUR', unitId: NIA });

    const tillaberi = await db.vehicle.findFirst({
      where: { unitId: TIL },
      select: { id: true, unitId: true },
    });

    expect(() => assertUnitVisible(scope, tillaberi?.unitId)).toThrowError(HttpError);

    try {
      assertUnitVisible(scope, tillaberi?.unitId);
    } catch (error) {
      // 404 et non 403 : un « interdit » confirmerait l'existence de
      // l'identifiant essayé.
      expect((error as HttpError).status).toBe(404);
    }
  });

  it("laisse l'administrateur atteindre toute la flotte", async () => {
    const scope = await resolver.visibleUnitIds({ role: 'ADMIN', unitId: NIA });

    const vehicles = await db.vehicle.findMany({ where: unitScopeFilter(scope) });
    const units = new Set(vehicles.map((vehicle) => vehicle.unitId));

    expect(units.size).toBeGreaterThan(1);
    expect(units).toContain(TIL);
  });
});
