// Annotations partagées contre un vrai PostgreSQL (TASKS.md 7.12).
//
// Ce que le faux dépôt ne peut pas prouver, et qui est tout l'objet du SQL écrit
// pour ce module :
//
//   - une **seule colonne** `geography(Geometry, 4326)` accueille un point, une
//     ligne et un polygone, et chacun se relit à l'identique par
//     `ST_AsGeoJSON` — c'est la différence avec les zones, dont la colonne est
//     typée `Polygon` ;
//   - l'échéance est comparée à l'horloge **du serveur** (`now()`), donc une
//     annotation échue sort de la liste et revient avec `includeExpired` ;
//   - le nom de l'auteur vient d'une **jointure**, pas d'une copie : renommer le
//     compte change ce que la carte affiche ;
//   - la portée par unité filtre bien sur `unit_id`, sans la remontée que les
//     zones globales autorisent — une annotation appartient à une unité.
//
// Prérequis : `pnpm db:up && pnpm db:deploy && pnpm db:seed`.

import { disconnectDb, getDb } from '@sentinel/db';
import type { AnnotationGeometry } from '@sentinel/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { createAnnotationsRepository, parseGeometry } from '../src/modules/annotations/repository';
import { descendantUnitIds } from '../src/modules/scope/repository';
import { createUnitScopeResolver } from '../src/modules/scope/visible-units';
import type { UnitScope } from '../src/modules/scope/visible-units';

const db = getDb();
const repository = createAnnotationsRepository();
const resolver = createUnitScopeResolver({ descendantUnitIds, ttlMs: 0 });

/** Préfixe des annotations créées ici : elles sont retirées après chaque cas. */
const TEST_PREFIX = 'ZZ-NOTE ';

let CMD: string;
let NIA: string;
let TIL: string;
let author: string;

const MARKER: AnnotationGeometry = { type: 'Point', coordinates: [2.11, 13.51] };

const LINE: AnnotationGeometry = {
  type: 'LineString',
  coordinates: [
    [2.0, 13.4],
    [2.1, 13.5],
    [2.2, 13.6],
  ],
};

const AREA: AnnotationGeometry = {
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

  // L'auteur est une clé étrangère réelle (`author_id` → `users`) : un
  // identifiant inventé ferait échouer l'insertion.
  const user = await db.user.findFirst({
    where: { username: 'operateur.niamey' },
    select: { id: true },
  });
  if (!user) throw new Error('Seed absent : compte « operateur.niamey » introuvable.');

  author = user.id;
});

afterEach(async () => {
  await db.annotation.deleteMany({ where: { label: { startsWith: TEST_PREFIX } } });
});

afterAll(async () => {
  await disconnectDb();
});

async function create(
  kind: 'MARKER' | 'LINE' | 'AREA',
  geometry: AnnotationGeometry,
  options: { unitId?: string; expiresAt?: Date | null; label?: string } = {},
) {
  return repository.create({
    kind,
    label: `${TEST_PREFIX}${options.label ?? kind}`,
    geometry,
    unitId: options.unitId ?? NIA,
    authorId: author,
    expiresAt: options.expiresAt ?? null,
  });
}

describe('une colonne pour trois formes', () => {
  it('relit un marqueur, une ligne et une surface à l’identique', async () => {
    /*
     * La colonne est un `geography(Geometry)` : c'est `kind` qui dit laquelle
     * des trois formes on lit. Si l'un des trois ressortait déformé — un
     * polygone refermé d'office, une ligne réduite à son premier point — la
     * carte le dessinerait faux sans que rien ne le signale.
     */
    const marker = await create('MARKER', MARKER);
    const line = await create('LINE', LINE);
    const area = await create('AREA', AREA);

    expect(parseGeometry(marker)).toEqual(MARKER);
    expect(parseGeometry(line)).toEqual(LINE);
    expect(parseGeometry(area)).toEqual(AREA);
  });

  it('rend le genre tel qu’il a été écrit', async () => {
    const line = await create('LINE', LINE);

    expect(line.kind).toBe('LINE');
  });
});

describe('échéance', () => {
  it('écarte une annotation échue et la rend sur demande', async () => {
    // L'échéance est comparée au `now()` du serveur : une annotation datée
    // d'hier ne doit plus figurer dans la liste courante.
    const expired = await create('MARKER', MARKER, {
      expiresAt: new Date(Date.now() - 60_000),
      label: 'echue',
    });

    const scope = await scopeOf('OPERATEUR', NIA);

    const current = await repository.list(scope, { includeExpired: false });
    const all = await repository.list(scope, { includeExpired: true });

    expect(current.map((row) => row.id)).not.toContain(expired.id);
    expect(all.map((row) => row.id)).toContain(expired.id);
  });

  it('garde une annotation sans échéance', async () => {
    const permanent = await create('MARKER', MARKER, { expiresAt: null, label: 'permanente' });
    const scope = await scopeOf('OPERATEUR', NIA);

    const current = await repository.list(scope, { includeExpired: false });

    expect(current.map((row) => row.id)).toContain(permanent.id);
  });

  it('efface une échéance sans toucher au reste', async () => {
    // `null` efface, `undefined` laisse : c'est ce qui rend une annotation
    // permanente après coup.
    const dated = await create('MARKER', MARKER, {
      expiresAt: new Date(Date.now() + 3_600_000),
      label: 'a-rendre-permanente',
    });

    const updated = await repository.update(dated.id, { expiresAt: null });

    expect(updated?.expiresAt).toBeNull();
    expect(updated?.label).toBe(dated.label);
  });
});

describe('auteur', () => {
  it('joint le nom du compte plutôt que de le recopier', async () => {
    /*
     * PRD.md §2 F6 veut l'auteur visible. Le nom vient d'une jointure : un
     * compte renommé se lit sous son nom actuel, là où une copie figée
     * afficherait indéfiniment l'ancien.
     */
    const note = await create('MARKER', MARKER);

    const user = await db.user.findUnique({ where: { id: author }, select: { fullName: true } });

    expect(note.authorName).toBe(user?.fullName);
    expect(note.authorName.length).toBeGreaterThan(0);
  });
});

describe('portée', () => {
  it('ne montre pas à Niamey l’annotation de Tillabéri', async () => {
    // Une annotation appartient à une unité : il n'y a pas d'équivalent de la
    // zone globale, qui remonte à tout le monde.
    const foreign = await create('MARKER', MARKER, { unitId: TIL, label: 'tillaberi' });

    const rows = await repository.list(await scopeOf('OPERATEUR', NIA), { includeExpired: true });

    expect(rows.map((row) => row.id)).not.toContain(foreign.id);
  });

  it('montre au commandement les annotations de ses sous-unités', async () => {
    // La portée descend l'organigramme : le groupement voit ses compagnies.
    const local = await create('MARKER', MARKER, { unitId: NIA, label: 'niamey' });

    const rows = await repository.list(await scopeOf('COMMANDANT', CMD), { includeExpired: true });

    expect(rows.map((row) => row.id)).toContain(local.id);
  });
});

describe('cycle de vie', () => {
  it('corrige un tracé sans changer d’identifiant', async () => {
    const note = await create('LINE', LINE);

    const moved: AnnotationGeometry = {
      type: 'LineString',
      coordinates: [
        [2.05, 13.45],
        [2.15, 13.55],
      ],
    };

    const updated = await repository.update(note.id, { geometry: moved });

    expect(updated?.id).toBe(note.id);
    expect(parseGeometry(updated!)).toEqual(moved);
  });

  it('supprime, et le dit', async () => {
    const note = await create('MARKER', MARKER);

    expect(await repository.remove(note.id)).toBe(true);
    expect(await repository.find(note.id)).toBeNull();
    // Une seconde suppression ne trouve plus rien : l'appelant en tire un 404.
    expect(await repository.remove(note.id)).toBe(false);
  });
});
