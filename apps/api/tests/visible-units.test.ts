// Portée par unité (TASKS.md 2.4).
//
// La récursion elle-même est éprouvée contre un vrai PostgreSQL dans
// `scope.db.test.ts` — une descente d'arbre écrite en SQL ne se vérifie pas
// contre une fausse implémentation. Ici on éprouve la couche au-dessus : le
// rôle qui échappe à la portée, la mémorisation, et les fragments de filtre
// que toutes les requêtes de données devront employer.

import { describe, expect, it, vi } from 'vitest';

import {
  createUnitScopeResolver,
  isUnitVisible,
  unitScopeArray,
  unitScopeFilter,
} from '../src/modules/scope/visible-units';
import type { UnitScope } from '../src/modules/scope/visible-units';

const CMD = '11111111-1111-4111-8111-111111111111';
const NIA = '22222222-2222-4222-8222-222222222222';
const TIL = '33333333-3333-4333-8333-333333333333';

/** Arbre du seed : GN-CMD porte GN-NIA et GN-TIL. */
const TREE: Record<string, string[]> = {
  [CMD]: [CMD, NIA, TIL],
  [NIA]: [NIA],
  [TIL]: [TIL],
};

function build(overrides: { ttlMs?: number; now?: () => number } = {}) {
  const descendantUnitIds = vi.fn((rootId: string) => Promise.resolve(TREE[rootId] ?? []));

  const resolver = createUnitScopeResolver({
    descendantUnitIds,
    ...(overrides.ttlMs === undefined ? {} : { ttlMs: overrides.ttlMs }),
    ...(overrides.now === undefined ? {} : { now: overrides.now }),
  });

  return { resolver, descendantUnitIds };
}

describe('visibleUnitIds', () => {
  it("donne à un opérateur son unité et rien d'autre", async () => {
    const { resolver } = build();

    const scope = await resolver.visibleUnitIds({ role: 'OPERATEUR', unitId: NIA });

    expect(scope).toEqual({ all: false, unitIds: [NIA] });
  });

  it("donne à un commandant de l'unité racine tout l'arbre", async () => {
    const { resolver } = build();

    const scope = await resolver.visibleUnitIds({ role: 'COMMANDANT', unitId: CMD });

    expect(scope.all).toBe(false);
    expect(scope.all === false && [...scope.unitIds].sort()).toEqual([CMD, NIA, TIL].sort());
  });

  /**
   * PRD.md §1 : « ADMIN : Tout ». Sa portée n'est pas « la liste des unités
   * connues à cet instant » mais l'absence de restriction — sans quoi une
   * unité créée après l'émission de son jeton lui resterait invisible, et il
   * ne pourrait pas administrer ce qu'il vient de créer.
   */
  it("affranchit l'administrateur de l'arborescence", async () => {
    const { resolver, descendantUnitIds } = build();

    const scope = await resolver.visibleUnitIds({ role: 'ADMIN', unitId: NIA });

    expect(scope).toEqual({ all: true });
    // Et sans même consulter l'arbre : la question ne se pose pas.
    expect(descendantUnitIds).not.toHaveBeenCalled();
  });

  it("n'accorde à un compte machine aucune unité de plus qu'à un opérateur", async () => {
    const { resolver } = build();

    const scope = await resolver.visibleUnitIds({ role: 'TERMINAL', unitId: NIA });

    expect(scope).toEqual({ all: false, unitIds: [NIA] });
  });

  /**
   * Une unité supprimée entre l'émission du jeton et son usage ne doit pas
   * transformer son occupant en observateur d'un ensemble vide — ni, pire,
   * produire une portée vide qu'un filtre mal écrit interpréterait comme
   * « aucune restriction ».
   */
  it('conserve son unité de rattachement même si la lecture revient vide', async () => {
    const resolver = createUnitScopeResolver({ descendantUnitIds: () => Promise.resolve([]) });

    const scope = await resolver.visibleUnitIds({ role: 'OPERATEUR', unitId: NIA });

    expect(scope).toEqual({ all: false, unitIds: [NIA] });
  });
});

describe('mémorisation', () => {
  it("ne lit l'arbre qu'une fois pendant la durée de vie du cache", async () => {
    const { resolver, descendantUnitIds } = build({ ttlMs: 60_000 });
    const user = { role: 'OPERATEUR', unitId: NIA } as const;

    await resolver.visibleUnitIds(user);
    await resolver.visibleUnitIds(user);

    expect(descendantUnitIds).toHaveBeenCalledTimes(1);
  });

  it('relit après expiration', async () => {
    let clock = 0;
    const { resolver, descendantUnitIds } = build({ ttlMs: 1_000, now: () => clock });
    const user = { role: 'OPERATEUR', unitId: NIA } as const;

    await resolver.visibleUnitIds(user);
    clock = 1_001;
    await resolver.visibleUnitIds(user);

    expect(descendantUnitIds).toHaveBeenCalledTimes(2);
  });

  // Un poste de commandement qui ouvre douze onglets sur un cache froid ne
  // doit pas déclencher douze récursions identiques.
  it('partage une même lecture entre des appels simultanés', async () => {
    const { resolver, descendantUnitIds } = build();
    const user = { role: 'OPERATEUR', unitId: NIA } as const;

    await Promise.all([
      resolver.visibleUnitIds(user),
      resolver.visibleUnitIds(user),
      resolver.visibleUnitIds(user),
    ]);

    expect(descendantUnitIds).toHaveBeenCalledTimes(1);
  });

  it('oublie tout sur reset — une réorganisation prend effet immédiatement', async () => {
    const { resolver, descendantUnitIds } = build({ ttlMs: 60_000 });
    const user = { role: 'OPERATEUR', unitId: NIA } as const;

    await resolver.visibleUnitIds(user);
    resolver.reset();
    await resolver.visibleUnitIds(user);

    expect(descendantUnitIds).toHaveBeenCalledTimes(2);
  });

  it('ne mémorise rien lorsque la durée est nulle', async () => {
    const { resolver, descendantUnitIds } = build({ ttlMs: 0 });
    const user = { role: 'OPERATEUR', unitId: NIA } as const;

    await resolver.visibleUnitIds(user);
    await resolver.visibleUnitIds(user);

    expect(descendantUnitIds).toHaveBeenCalledTimes(2);
  });
});

describe('fragments de filtrage', () => {
  const scoped: UnitScope = { all: false, unitIds: [NIA] };
  const total: UnitScope = { all: true };

  it('restreint une requête Prisma à la portée', () => {
    expect(unitScopeFilter(scoped)).toEqual({ unitId: { in: [NIA] } });
  });

  /**
   * Pour une portée totale, le fragment est vide : la requête n'est pas
   * restreinte *par construction*, et non parce qu'un `if` a été oublié.
   */
  it('ne restreint rien pour une portée totale', () => {
    expect(unitScopeFilter(total)).toEqual({});
  });

  it('rend la liste attendue par le SQL brut, ou null', () => {
    expect(unitScopeArray(scoped)).toEqual([NIA]);
    expect(unitScopeArray(total)).toBeNull();
  });

  it('reconnaît une unité dans la portée', () => {
    expect(isUnitVisible(scoped, NIA)).toBe(true);
    expect(isUnitVisible(scoped, TIL)).toBe(false);
    expect(isUnitVisible(total, TIL)).toBe(true);
  });
});
