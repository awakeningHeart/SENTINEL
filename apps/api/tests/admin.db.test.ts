// Répertoire d'administration contre un vrai PostgreSQL (TASKS.md 7.13).
//
// Ce que le faux dépôt ne peut pas prouver :
//
//   - l'**affectation** d'un terminal se remplace dans une transaction, et
//     l'invariant « au plus une ouverte à la fois » tient — c'est lui qui décide
//     à quel véhicule l'ingestion attribuera les positions suivantes ;
//   - l'**historique** des affectations est conservé, comme l'exige PRD.md §2 F7,
//     au lieu d'être écrasé ;
//   - la **portée** filtre bien sur `unit_id` en base ;
//   - une réinitialisation de mot de passe **rouvre** le compte : verrou levé,
//     compteur d'échecs remis à zéro, changement imposé.
//
// Prérequis : `pnpm db:up && pnpm db:deploy && pnpm db:seed`.

import { disconnectDb, getDb } from '@sentinel/db';
import { hashSecret } from '@sentinel/shared/crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { createDirectoryRepository } from '../src/modules/admin/repository';

const db = getDb();
const repository = createDirectoryRepository();

/** Préfixe des objets créés ici : ils sont retirés après chaque cas. */
const TEST_PREFIX = 'ZZ-ADM';

let CMD: string;
let NIA: string;
let TIL: string;
let niameyVehicle: string;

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

  const vehicle = await db.vehicle.findFirst({ where: { unitId: nia }, select: { id: true } });
  if (!vehicle) throw new Error('Seed absent : aucun véhicule à Niamey.');

  niameyVehicle = vehicle.id;
});

afterEach(async () => {
  const devices = await db.device.findMany({
    where: { serial: { startsWith: TEST_PREFIX } },
    select: { id: true },
  });

  await db.deviceAssignment.deleteMany({ where: { deviceId: { in: devices.map((d) => d.id) } } });
  await db.device.deleteMany({ where: { serial: { startsWith: TEST_PREFIX } } });
  await db.vehicle.deleteMany({ where: { callSign: { startsWith: TEST_PREFIX } } });
  await db.user.deleteMany({ where: { username: { startsWith: 'zz-adm' } } });
});

afterAll(async () => {
  await disconnectDb();
});

describe('répertoires', () => {
  it('rend l’organigramme du seed', async () => {
    const units = await repository.units();

    expect(units.map((unit) => unit.code)).toEqual(
      expect.arrayContaining(['GN-CMD', 'GN-NIA', 'GN-TIL']),
    );
    // Le groupement porte les deux compagnies : c'est ce qui permet de dessiner
    // l'arbre plutôt qu'une liste.
    expect(units.find((unit) => unit.code === 'GN-NIA')?.parentId).toBe(CMD);
  });

  it('filtre les véhicules par unité', async () => {
    const niamey = await repository.vehicles([NIA]);
    const partout = await repository.vehicles(null);

    expect(niamey.every((vehicle) => vehicle.unitId === NIA)).toBe(true);
    expect(partout.length).toBeGreaterThan(niamey.length);
    // La portée totale se traduit par l'absence de clause, pas par la liste de
    // toutes les unités : c'est ce que `null` veut dire ici.
    expect(partout.some((vehicle) => vehicle.unitId === TIL)).toBe(true);
  });
});

describe('comptes', () => {
  it('rouvre un compte verrouillé en réinitialisant son mot de passe', async () => {
    /*
     * Un compte fermé par cinq échecs (SECURITY.md §1) se rouvre en lui remettant
     * un secret : laisser le verrou en place obligerait à attendre quinze minutes
     * après l'avoir dicté à son destinataire.
     */
    const created = await repository.createUser({
      username: 'zz-adm.verrouille',
      fullName: 'Compte verrouillé',
      role: 'OPERATEUR',
      unitId: NIA,
      passwordHash: await hashSecret('mot-de-passe-de-test-1234'),
    });

    await db.user.update({
      where: { id: created.id },
      data: { failedLoginCount: 5, lockedUntil: new Date(Date.now() + 900_000) },
    });

    const reset = await repository.resetPassword(
      created.id,
      await hashSecret('un-autre-mot-de-passe-5678'),
    );

    expect(reset?.lockedUntil).toBeNull();
    expect(reset?.mustChangePassword).toBe(true);

    const row = await db.user.findUnique({
      where: { id: created.id },
      select: { failedLoginCount: true },
    });
    expect(row?.failedLoginCount).toBe(0);
  });
});

describe('terminaux', () => {
  async function newDevice(suffix: string) {
    return repository.createDevice({
      serial: `${TEST_PREFIX}-${suffix}`,
      model: null,
      keyHash: await hashSecret(`cle-de-test-${suffix}`),
      keyPrefix: `zzadm${suffix}`,
    });
  }

  it('remplace l’affectation ouverte et garde l’historique', async () => {
    /*
     * L'invariant « au plus une affectation ouverte par terminal » n'est porté
     * par aucune contrainte : Prisma ne sait pas décrire une unicité partielle
     * (`schema.prisma`). C'est la transaction de `assignDevice` qui le tient, et
     * c'est donc ici qu'il se vérifie — sur de vraies lignes.
     */
    const device = await newDevice('a1');

    const first = await repository.assignDevice(device.id, niameyVehicle, new Date());
    expect(first?.assignment?.vehicleId).toBe(niameyVehicle);

    const others = await db.vehicle.findMany({
      where: { unitId: NIA, id: { not: niameyVehicle } },
      select: { id: true },
      take: 1,
    });
    const second = others[0];
    if (second === undefined) throw new Error('Seed trop maigre : un seul véhicule à Niamey.');

    const moved = await repository.assignDevice(device.id, second.id, new Date());
    expect(moved?.assignment?.vehicleId).toBe(second.id);

    const rows = await db.deviceAssignment.findMany({
      where: { deviceId: device.id },
      orderBy: { startedAt: 'asc' },
      select: { vehicleId: true, endedAt: true },
    });

    // Deux périodes, une seule ouverte : l'historique de PRD.md §2 F7 est
    // conservé, et l'ingestion ne peut pas hésiter entre deux véhicules.
    expect(rows).toHaveLength(2);
    expect(rows.filter((row) => row.endedAt === null)).toHaveLength(1);
    expect(rows[0]?.endedAt).not.toBeNull();
  });

  it('retire l’affectation sans supprimer son histoire', async () => {
    const device = await newDevice('a2');

    await repository.assignDevice(device.id, niameyVehicle, new Date());
    const released = await repository.assignDevice(device.id, null, new Date());

    expect(released?.assignment).toBeNull();

    const rows = await db.deviceAssignment.findMany({ where: { deviceId: device.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.endedAt).not.toBeNull();
  });

  it('relève la révocation en changeant de clé, et joint le véhicule affecté', async () => {
    const device = await newDevice('a3');

    await repository.assignDevice(device.id, niameyVehicle, new Date());
    await repository.revokeDevice(device.id);

    const rotated = await repository.rotateKey(
      device.id,
      await hashSecret('cle-neuve-0000'),
      'zzadmnew',
    );

    expect(rotated?.isRevoked).toBe(false);
    expect(rotated?.keyPrefix).toBe('zzadmnew');
    // La jointure rend l'indicatif : un numéro de série et un UUID de véhicule
    // ne se lisent pas côte à côte sur un écran d'administration.
    expect(rotated?.assignment?.callSign).toBeTruthy();
  });

  it('signale un numéro de série déjà pris plutôt que de lever une erreur brute', async () => {
    await newDevice('a4');

    await expect(newDevice('a4')).rejects.toMatchObject({ name: 'Duplicate' });
  });
});
