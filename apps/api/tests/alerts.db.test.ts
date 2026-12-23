// Alertes et règles contre un vrai PostgreSQL (TASKS.md 3.7).
//
// Deux propriétés que le faux dépôt ne peut pas établir :
//
//   - la portée des **alertes** passe par une jointure : `alerts` n'a pas
//     d'unité, elle en hérite de son véhicule. C'est `unitScopeFilter` appliqué à
//     la relation imbriquée, et une faute d'inattention y donnerait un filtre
//     sans effet — c'est-à-dire toutes les alertes de la flotte ;
//   - la portée des **règles** combine trois cas dans un `OR` : globale, par
//     unité, par véhicule. Le premier doit rester visible de tous.
//
// Prérequis : `pnpm db:up && pnpm db:deploy && pnpm db:seed`.

import { disconnectDb, getDb } from '@sentinel/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createAlertsRepository } from '../src/modules/alerts/repository';
import { descendantUnitIds } from '../src/modules/scope/repository';
import { createUnitScopeResolver } from '../src/modules/scope/visible-units';
import type { UnitScope } from '../src/modules/scope/visible-units';

const db = getDb();
const repository = createAlertsRepository();
const resolver = createUnitScopeResolver({ descendantUnitIds, ttlMs: 0 });

const CALL_SIGN_NIA = 'ZZA-NIA';
const CALL_SIGN_TIL = 'ZZA-TIL';

let CMD: string;
let NIA: string;
let TIL: string;
let operator: string;
let vehicleNia: string;
let vehicleTil: string;

const alertIds: string[] = [];
const ruleIds: string[] = [];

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

/** Crée une alerte comme le fera le moteur de la phase 5. */
async function raise(vehicleId: string, triggeredAt: Date): Promise<string> {
  const alert = await db.alert.create({
    data: {
      type: 'PERTE_COMM',
      vehicleId,
      severity: 'HAUTE',
      triggeredAt,
      context: { lastSeenAt: triggeredAt.toISOString() },
    },
    select: { id: true },
  });

  alertIds.push(alert.id);

  return alert.id;
}

beforeAll(async () => {
  CMD = await unitId('GN-CMD');
  NIA = await unitId('GN-NIA');
  TIL = await unitId('GN-TIL');

  const user = await db.user.findFirst({
    where: { username: 'operateur.niamey' },
    select: { id: true },
  });
  if (!user) throw new Error('Seed absent : compte « operateur.niamey » introuvable.');
  operator = user.id;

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
  await db.alert.deleteMany({ where: { id: { in: alertIds } } });
  await db.alertRule.deleteMany({ where: { id: { in: ruleIds } } });
  await db.vehicle.deleteMany({ where: { callSign: { in: [CALL_SIGN_NIA, CALL_SIGN_TIL] } } });
  await disconnectDb();
});

/** Ne garde que ce que ce fichier a écrit : la base peut contenir autre chose. */
const own = (rows: { id: string }[]): string[] =>
  rows.map((row) => row.id).filter((id) => alertIds.includes(id) || ruleIds.includes(id));

describe('portée des alertes, par le véhicule porteur', () => {
  it('ne rend à Niamey que les alertes de ses véhicules', async () => {
    const mine = await raise(vehicleNia, new Date('2026-08-12T08:00:00Z'));
    const other = await raise(vehicleTil, new Date('2026-08-12T08:01:00Z'));

    const rows = await repository.list(await scopeOf('OPERATEUR', NIA), { limit: 100 });

    expect(own(rows)).toContain(mine);
    expect(own(rows)).not.toContain(other);
  });

  it('rend au commandant du groupement les alertes des deux compagnies', async () => {
    const niamey = await raise(vehicleNia, new Date('2026-08-12T08:02:00Z'));
    const tillaberi = await raise(vehicleTil, new Date('2026-08-12T08:03:00Z'));

    const rows = await repository.list(await scopeOf('COMMANDANT', CMD), { limit: 100 });

    expect(own(rows)).toEqual(expect.arrayContaining([niamey, tillaberi]));
  });

  it('filtre par état, sévérité et fenêtre', async () => {
    const id = await raise(vehicleNia, new Date('2026-08-12T09:00:00Z'));
    const scope = await scopeOf('OPERATEUR', NIA);

    const active = await repository.list(scope, { limit: 100, status: 'ACTIVE' });
    const resolved = await repository.list(scope, { limit: 100, status: 'RESOLUE' });
    const window = await repository.list(scope, {
      limit: 100,
      from: new Date('2026-08-12T08:59:00Z'),
      to: new Date('2026-08-12T09:01:00Z'),
    });
    const wrongSeverity = await repository.list(scope, { limit: 100, severity: 'BASSE' });

    expect(own(active)).toContain(id);
    expect(own(resolved)).not.toContain(id);
    expect(own(window)).toEqual([id]);
    expect(own(wrongSeverity)).not.toContain(id);
  });
});

describe('cycle de vie', () => {
  it('acquitte une alerte active, une seule fois', async () => {
    const id = await raise(vehicleNia, new Date('2026-08-12T10:00:00Z'));
    const at = new Date('2026-08-12T10:05:00Z');

    const first = await repository.acknowledge(id, operator, at);
    const second = await repository.acknowledge(id, operator, new Date('2026-08-12T10:06:00Z'));

    expect(first?.status).toBe('ACQUITTEE');
    expect(first?.ackById).toBe(operator);
    expect(first?.ackAt?.toISOString()).toBe(at.toISOString());
    // La garde `status = ACTIVE` : le second passage n'écrase rien, et
    // l'acquittement reste attribué au premier.
    expect(second).toBeNull();
  });

  it('clôt depuis ACTIVE comme depuis ACQUITTEE', async () => {
    const direct = await raise(vehicleNia, new Date('2026-08-12T11:00:00Z'));
    const acknowledged = await raise(vehicleNia, new Date('2026-08-12T11:01:00Z'));

    await repository.acknowledge(acknowledged, operator, new Date('2026-08-12T11:02:00Z'));

    const at = new Date('2026-08-12T11:10:00Z');
    const first = await repository.resolve(direct, 'Liaison rétablie', at);
    const second = await repository.resolve(acknowledged, 'Véhicule retrouvé', at);

    expect(first?.status).toBe('RESOLUE');
    expect(first?.resolution).toBe('Liaison rétablie');
    expect(second?.status).toBe('RESOLUE');
    // L'acquittement précédent est conservé : c'est une trace, pas un état de
    // travail.
    expect(second?.ackById).toBe(operator);
  });

  it("n'écrase pas la résolution d'une alerte déjà close", async () => {
    const id = await raise(vehicleNia, new Date('2026-08-12T12:00:00Z'));

    await repository.resolve(id, 'Premier constat', new Date('2026-08-12T12:05:00Z'));
    const again = await repository.resolve(id, 'Second constat', new Date('2026-08-12T12:10:00Z'));

    expect(again).toBeNull();
    expect((await repository.find(id))?.resolution).toBe('Premier constat');
  });
});

describe('portée des règles', () => {
  async function rule(input: {
    scopeUnitId?: string | null;
    scopeVehicleId?: string | null;
  }): Promise<string> {
    const created = await repository.createRule({
      type: 'IMMOBILISATION',
      scopeUnitId: input.scopeUnitId ?? null,
      scopeVehicleId: input.scopeVehicleId ?? null,
      params: { minutes: 30 },
      isEnabled: true,
    });

    ruleIds.push(created.id);

    return created.id;
  }

  it('montre les règles globales à toutes les unités', async () => {
    const global = await rule({});

    const niamey = await repository.listRules(await scopeOf('OPERATEUR', NIA));
    const tillaberi = await repository.listRules(await scopeOf('OPERATEUR', TIL));

    expect(own(niamey)).toContain(global);
    expect(own(tillaberi)).toContain(global);
  });

  it("cloisonne les règles d'unité", async () => {
    const forNiamey = await rule({ scopeUnitId: NIA });

    const rows = await repository.listRules(await scopeOf('OPERATEUR', TIL));

    expect(own(rows)).not.toContain(forNiamey);
  });

  /** Une règle par véhicule suit la portée de son véhicule — d'où la jointure. */
  it("cloisonne les règles de véhicule par l'unité du véhicule", async () => {
    const forTillaberi = await rule({ scopeVehicleId: vehicleTil });

    const niamey = await repository.listRules(await scopeOf('OPERATEUR', NIA));
    const tillaberi = await repository.listRules(await scopeOf('OPERATEUR', TIL));

    expect(own(niamey)).not.toContain(forTillaberi);
    expect(own(tillaberi)).toContain(forTillaberi);
  });

  it('modifie les paramètres et supprime la règle', async () => {
    const id = await rule({ scopeUnitId: NIA });

    const updated = await repository.updateRule(id, { params: { minutes: 45 }, isEnabled: false });
    expect(updated?.params).toEqual({ minutes: 45 });
    expect(updated?.isEnabled).toBe(false);

    expect(await repository.removeRule(id)).toBe(true);
    expect(await repository.findRule(id)).toBeNull();
    expect(await repository.removeRule(id)).toBe(false);
  });
});
