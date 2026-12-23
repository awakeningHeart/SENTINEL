// Visibilité de la messagerie contre un vrai PostgreSQL (TASKS.md 3.6).
//
// Une seule chose à établir ici, mais c'est la plus fragile du module : la
// requête de lecture combine **deux** appartenances — celle du véhicule et celle
// de l'unité destinataire — et la seconde comporte une remontée récursive de
// l'organigramme. Une diffusion générale est adressée au-dessus de son lecteur ;
// sans la remontée, elle n'atteindrait personne, et l'anomalie serait invisible :
// chacun verrait une messagerie qui fonctionne.
//
// Prérequis : `pnpm db:up && pnpm db:deploy && pnpm db:seed`.

import { disconnectDb, getDb } from '@sentinel/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createMessagesRepository } from '../src/modules/messages/repository';
import { descendantUnitIds } from '../src/modules/scope/repository';
import { createUnitScopeResolver } from '../src/modules/scope/visible-units';
import type { UnitScope } from '../src/modules/scope/visible-units';

const db = getDb();
const repository = createMessagesRepository();
const resolver = createUnitScopeResolver({ descendantUnitIds, ttlMs: 0 });

const CALL_SIGN_NIA = 'ZZF-NIA';
const CALL_SIGN_TIL = 'ZZF-TIL';

let CMD: string;
let NIA: string;
let TIL: string;
let sender: string;
let vehicleNia: string;
let vehicleTil: string;

/** Les messages écrits ici, retirés en fin de fichier. */
const written: string[] = [];

async function unitId(code: string): Promise<string> {
  const unit = await db.unit.findUnique({ where: { code }, select: { id: true } });
  if (!unit) throw new Error(`Seed absent (${code}) : lancer « pnpm db:seed ».`);

  return unit.id;
}

async function scopeOf(
  role: 'OPERATEUR' | 'COMMANDANT' | 'ADMIN',
  unit: string,
): Promise<UnitScope> {
  return resolver.visibleUnitIds({ role, unitId: unit });
}

async function write(input: {
  vehicleId?: string;
  targetUnitId?: string;
  deviceTime: Date;
}): Promise<string> {
  const created = await repository.create({
    code: 'MISSION_RECUE',
    body: null,
    senderUserId: sender,
    vehicleId: input.vehicleId ?? null,
    targetUnitId: input.targetUnitId ?? null,
    sentAt: input.deviceTime,
  });

  written.push(created.id);

  return created.id;
}

beforeAll(async () => {
  CMD = await unitId('GN-CMD');
  NIA = await unitId('GN-NIA');
  TIL = await unitId('GN-TIL');

  const user = await db.user.findFirst({ where: { username: 'commandant' }, select: { id: true } });
  if (!user) throw new Error('Seed absent : compte « commandant » introuvable.');
  sender = user.id;

  const nia = await db.vehicle.upsert({
    where: { callSign: CALL_SIGN_NIA },
    create: { callSign: CALL_SIGN_NIA, type: 'LEGER', unitId: NIA },
    update: {},
    select: { id: true },
  });
  const til = await db.vehicle.upsert({
    where: { callSign: CALL_SIGN_TIL },
    create: { callSign: CALL_SIGN_TIL, type: 'LEGER', unitId: TIL },
    update: {},
    select: { id: true },
  });

  vehicleNia = nia.id;
  vehicleTil = til.id;
});

afterAll(async () => {
  await db.message.deleteMany({ where: { id: { in: written } } });
  await db.vehicle.deleteMany({ where: { callSign: { in: [CALL_SIGN_NIA, CALL_SIGN_TIL] } } });
  await disconnectDb();
});

/** Ne garde que les messages écrits par ce fichier : la base peut en contenir d'autres. */
const own = (rows: { id: string }[]): string[] =>
  rows.map((row) => row.id).filter((id) => written.includes(id));

describe('lecture du fil, portée réelle', () => {
  it('rend les messages du véhicule visible et ceux des autres non', async () => {
    const niamey = await write({
      vehicleId: vehicleNia,
      deviceTime: new Date('2026-08-12T08:00:00Z'),
    });
    const tillaberi = await write({
      vehicleId: vehicleTil,
      deviceTime: new Date('2026-08-12T08:01:00Z'),
    });

    const rows = await repository.list(await scopeOf('OPERATEUR', NIA), NIA, { limit: 100 });

    expect(own(rows)).toContain(niamey);
    expect(own(rows)).not.toContain(tillaberi);
  });

  /**
   * Le cas décisif : la diffusion est adressée au groupement, donc **au-dessus**
   * de l'opérateur, hors de sa portée descendante. Elle doit tout de même lui
   * parvenir — c'est le sens d'un ordre général.
   */
  it('fait remonter au lecteur une diffusion adressée à son unité parente', async () => {
    const broadcast = await write({
      targetUnitId: CMD,
      deviceTime: new Date('2026-08-12T08:02:00Z'),
    });

    const rows = await repository.list(await scopeOf('OPERATEUR', NIA), NIA, { limit: 100 });

    expect(own(rows)).toContain(broadcast);
  });

  it("ne montre pas à une compagnie la diffusion adressée à l'autre", async () => {
    const forNiamey = await write({
      targetUnitId: NIA,
      deviceTime: new Date('2026-08-12T08:03:00Z'),
    });

    const rows = await repository.list(await scopeOf('OPERATEUR', TIL), TIL, { limit: 100 });

    expect(own(rows)).not.toContain(forNiamey);
  });

  it('montre au commandant du groupement les diffusions de ses compagnies', async () => {
    const forNiamey = await write({
      targetUnitId: NIA,
      deviceTime: new Date('2026-08-12T08:04:00Z'),
    });

    const rows = await repository.list(await scopeOf('COMMANDANT', CMD), CMD, { limit: 100 });

    expect(own(rows)).toContain(forNiamey);
  });

  it("rend tout à l'administrateur, sans clause de visibilité", async () => {
    const tillaberi = await write({
      vehicleId: vehicleTil,
      deviceTime: new Date('2026-08-12T08:05:00Z'),
    });

    const rows = await repository.list(await scopeOf('ADMIN', NIA), NIA, { limit: 100 });

    expect(own(rows)).toContain(tillaberi);
  });
});

describe('filtres et curseur', () => {
  it('rend le fil du plus récent au plus ancien, et pagine sans recouvrement', async () => {
    const times = [
      new Date('2026-08-12T09:00:00Z'),
      new Date('2026-08-12T09:01:00Z'),
      new Date('2026-08-12T09:02:00Z'),
    ];

    for (const deviceTime of times) await write({ vehicleId: vehicleNia, deviceTime });

    const scope = await scopeOf('OPERATEUR', NIA);
    const first = await repository.list(scope, NIA, { limit: 2, vehicleId: vehicleNia });
    const cursor = first.at(-1)?.deviceTime;

    expect(first).toHaveLength(2);
    expect(first[0]?.deviceTime.getTime()).toBeGreaterThan(first[1]?.deviceTime.getTime() ?? 0);

    const second = await repository.list(scope, NIA, {
      limit: 2,
      vehicleId: vehicleNia,
      ...(cursor === undefined ? {} : { before: cursor }),
    });

    const overlap = second.filter((row) => first.some((seen) => seen.id === row.id));
    expect(overlap).toEqual([]);
  });

  it('filtre par état et par fenêtre', async () => {
    const id = await write({
      vehicleId: vehicleNia,
      deviceTime: new Date('2026-08-12T10:00:00Z'),
    });

    const scope = await scopeOf('OPERATEUR', NIA);

    const sent = await repository.list(scope, NIA, { limit: 100, status: 'ENVOYE' });
    const handled = await repository.list(scope, NIA, { limit: 100, status: 'TRAITE' });
    const window = await repository.list(scope, NIA, {
      limit: 100,
      from: new Date('2026-08-12T09:59:00Z'),
      to: new Date('2026-08-12T10:01:00Z'),
    });

    expect(own(sent)).toContain(id);
    expect(own(handled)).not.toContain(id);
    expect(own(window)).toEqual([id]);
  });
});

describe('transitions d’état', () => {
  it('horodate la lecture, puis le traitement, sans écraser le premier accusé', async () => {
    const id = await write({
      vehicleId: vehicleNia,
      deviceTime: new Date('2026-08-12T11:00:00Z'),
    });

    const readAt = new Date('2026-08-12T11:05:00Z');
    const handledAt = new Date('2026-08-12T11:10:00Z');

    const read = await repository.advance(id, 'ENVOYE', 'LU', readAt);
    expect(read?.status).toBe('LU');
    expect(read?.readAt?.toISOString()).toBe(readAt.toISOString());

    const handled = await repository.advance(id, 'LU', 'TRAITE', handledAt);
    expect(handled?.status).toBe('TRAITE');
    // L'instant de la première lecture est conservé : c'est une trace, pas un
    // champ de travail.
    expect(handled?.readAt?.toISOString()).toBe(readAt.toISOString());
    expect(handled?.handledAt?.toISOString()).toBe(handledAt.toISOString());
  });

  /**
   * La garde `status = from` en base : c'est elle qui règle la course entre deux
   * opérateurs acquittant le même message. Le perdant n'écrase rien.
   */
  it("n'écrit rien quand l'état de départ ne correspond plus", async () => {
    const id = await write({
      vehicleId: vehicleNia,
      deviceTime: new Date('2026-08-12T12:00:00Z'),
    });

    await repository.advance(id, 'ENVOYE', 'LU', new Date('2026-08-12T12:01:00Z'));
    const lost = await repository.advance(id, 'ENVOYE', 'TRAITE', new Date('2026-08-12T12:02:00Z'));

    expect(lost).toBeNull();
    expect((await repository.find(id))?.status).toBe('LU');
  });
});
