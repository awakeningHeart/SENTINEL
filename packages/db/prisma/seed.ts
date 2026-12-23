// Écriture du jeu de données de démonstration en base (TASKS.md 1.4).
// Les données elles-mêmes sont dans `seed-data.ts`.
//
// Rejouable : chaque objet est repris par sa clé naturelle (code d'unité,
// identifiant de connexion, indicatif, numéro de série). Relancer le seed ne
// crée pas de doublon et ne change aucun identifiant déjà distribué.
//
// Deux secrets sont tirés au hasard à chaque exécution, jamais écrits dans le
// dépôt :
//   - un mot de passe, commun aux six comptes de démonstration, affiché une
//     seule fois ; les comptes imposent son changement à la première connexion
//     (SECURITY.md §1) ;
//   - les douze clés de terminal, écrites dans `devices.local.json` à la racine
//     — le simulateur en a besoin par programme, et ce fichier est ignoré par
//     git.

import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { generateDeviceKey, hashSecret } from '@sentinel/shared/crypto';

import { disconnectDb, getDb } from '../src/index';
import { MAX_SPEED_BY_TYPE, UNITS, USERS, VEHICLES, ZONES } from './seed-data';

const db = getDb();

/** Racine du dépôt, depuis `packages/db/prisma`. */
const repoRoot = join(import.meta.dirname, '..', '..', '..');

/** Mot de passe de démonstration : 16 caractères, bien au-delà des 12 exigés. */
function generatePassword(): string {
  return randomBytes(12).toString('base64url');
}

async function main(): Promise<void> {
  // Un seed écrase des comptes et redistribue des clés de terminal. Sur une
  // base de production, c'est une panne, pas une commodité.
  if (process.env.NODE_ENV === 'production' && !process.argv.includes('--force')) {
    throw new Error(
      'Seed refusé : NODE_ENV=production. Relancer avec --force si la base est bien celle attendue.',
    );
  }

  const unitIds = new Map<string, string>();
  for (const unit of UNITS) {
    const parentId = unit.parentCode ? unitIds.get(unit.parentCode) : null;
    const row = await db.unit.upsert({
      where: { code: unit.code },
      update: { name: unit.name, parentId },
      create: { code: unit.code, name: unit.name, parentId },
    });
    unitIds.set(unit.code, row.id);
  }

  // Un seul hachage argon2id pour les six comptes : l'opération est
  // volontairement coûteuse (19 MiB, 2 passes), inutile de la répéter.
  const password = generatePassword();
  const passwordHash = await hashSecret(password);

  const userIds = new Map<string, string>();
  for (const user of USERS) {
    const unitId = unitIds.get(user.unitCode);
    if (!unitId) throw new Error(`Unité inconnue pour ${user.username} : ${user.unitCode}`);

    const row = await db.user.upsert({
      where: { username: user.username },
      update: {
        fullName: user.fullName,
        role: user.role,
        unitId,
        passwordHash,
        mustChangePassword: true,
        isActive: true,
      },
      create: {
        username: user.username,
        fullName: user.fullName,
        role: user.role,
        unitId,
        passwordHash,
      },
    });
    userIds.set(user.username, row.id);
  }

  const vehicleIds = new Map<string, string>();
  for (const vehicle of VEHICLES) {
    const unitId = unitIds.get(vehicle.unitCode);
    if (!unitId) throw new Error(`Unité inconnue pour ${vehicle.callSign} : ${vehicle.unitCode}`);

    const row = await db.vehicle.upsert({
      where: { callSign: vehicle.callSign },
      update: { type: vehicle.type, unitId, maxSpeedKmh: MAX_SPEED_BY_TYPE[vehicle.type] },
      create: {
        callSign: vehicle.callSign,
        type: vehicle.type,
        unitId,
        maxSpeedKmh: MAX_SPEED_BY_TYPE[vehicle.type],
      },
    });
    vehicleIds.set(vehicle.callSign, row.id);
  }

  // Un terminal par véhicule. Les clés sont retirées à chaque exécution : une
  // clé n'est lisible qu'une fois (SECURITY.md §2), un seed rejoué ne peut donc
  // pas restituer les précédentes — autant qu'elles restent en phase avec
  // `devices.local.json`.
  const credentials: { serial: string; callSign: string; prefix: string; key: string }[] = [];
  const deviceIds: string[] = [];

  for (const [index, vehicle] of VEHICLES.entries()) {
    const serial = `SNT-${String(index + 1).padStart(4, '0')}`;
    const { key, prefix } = generateDeviceKey();
    const keyHash = await hashSecret(key);

    const row = await db.device.upsert({
      where: { serial },
      update: { keyHash, keyPrefix: prefix, isRevoked: false },
      create: { serial, keyHash, keyPrefix: prefix, model: 'SNT-T1' },
    });

    deviceIds.push(row.id);
    credentials.push({ serial, callSign: vehicle.callSign, prefix, key });
  }

  // Affectations : reprises à zéro plutôt qu'ajoutées, faute de clé naturelle.
  // Un seed rejoué doit décrire la même flotte, pas empiler un historique
  // d'affectations imaginaire.
  await db.deviceAssignment.deleteMany({ where: { deviceId: { in: deviceIds } } });
  await db.deviceAssignment.createMany({
    data: VEHICLES.map((vehicle, index) => ({
      deviceId: deviceIds[index] as string,
      vehicleId: vehicleIds.get(vehicle.callSign) as string,
      // Affectés il y a un mois : l'historique n'est pas vide au premier écran.
      startedAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1_000),
    })),
  });

  // Les zones s'écrivent en SQL brut : `geom` est obligatoire et le client
  // Prisma ne sait pas renseigner une colonne PostGIS.
  const adminId = userIds.get('admin') as string;
  await db.geofence.deleteMany({ where: { name: { in: ZONES.map((zone) => zone.name) } } });

  for (const zone of ZONES) {
    const unitId = zone.unitCode ? (unitIds.get(zone.unitCode) as string) : null;

    if (zone.shape === 'polygon') {
      const geojson = JSON.stringify({ type: 'Polygon', coordinates: [zone.ring] });
      await db.$executeRaw`
        INSERT INTO geofences (id, name, kind, unit_id, geom, is_active, created_by)
        VALUES (gen_random_uuid(), ${zone.name}, ${zone.kind}::geofence_kind, ${unitId}::uuid,
                ST_GeomFromGeoJSON(${geojson})::geography, true, ${adminId}::uuid)`;
    } else {
      const [lon, lat] = zone.center;
      await db.$executeRaw`
        INSERT INTO geofences (id, name, kind, unit_id, geom, is_active, created_by)
        VALUES (gen_random_uuid(), ${zone.name}, ${zone.kind}::geofence_kind, ${unitId}::uuid,
                ST_Buffer(ST_SetSRID(ST_MakePoint(${lon}, ${lat}), 4326)::geography, ${zone.radiusM})::geography,
                true, ${adminId}::uuid)`;
    }
  }

  // Un contour qui se recoupe fausserait silencieusement tout le moteur
  // d'alertes : sur un polygone invalide, `ST_Contains` ne renvoie pas d'erreur,
  // il renvoie une mauvaise réponse.
  const invalid = await db.$queryRaw<{ name: string }[]>`
    SELECT name FROM geofences WHERE NOT ST_IsValid(geom::geometry)`;
  if (invalid.length > 0) {
    throw new Error(`Zones géométriquement invalides : ${invalid.map((z) => z.name).join(', ')}`);
  }

  const keyFile = join(repoRoot, 'devices.local.json');
  writeFileSync(
    keyFile,
    `${JSON.stringify(
      {
        avertissement:
          "Clés de terminal de démonstration. Régénérées à chaque `pnpm db:seed`, jamais versionnées. Ne pas réutiliser hors d'un poste de développement.",
        genereLe: new Date().toISOString(),
        terminaux: credentials,
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  console.log(`
Seed terminé.

  ${UNITS.length} unités, ${USERS.length} utilisateurs, ${VEHICLES.length} véhicules,
  ${credentials.length} terminaux affectés, ${ZONES.length} zones.

Comptes de démonstration — mot de passe commun, affiché une seule fois :

  ${USERS.map((user) => user.username).join('\n  ')}

  mot de passe : ${password}

  Changement imposé à la première connexion.

Clés de terminal (${credentials.map((c) => c.prefix).join(', ')})
écrites dans ${keyFile}.
`);
}

try {
  await main();
} finally {
  await disconnectDb();
}
