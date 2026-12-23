// Données du parcours de bout en bout (TASKS.md 8.5).
//
// Écrites directement en base, pas par le simulateur ni par l'ingestion :
// le parcours doit être **reproductible à la seconde près** — un véhicule en
// ligne, une trace récente, une alerte active — et attendre que le
// simulateur produise ce jeu de situation par le hasard du trafic serait
// exactement le genre de test que personne ne relance deux fois de suite.
//
// Idempotent, comme `packages/db/prisma/seed.ts` : chaque objet est repris
// par sa clé naturelle. Positions et alerte sont recréées à chaque exécution
// — le parcours doit toujours retrouver la même situation, pas l'empiler sur
// celle de la veille.

import { disconnectDb, getDb } from '@sentinel/db';
import { hashSecret } from '@sentinel/shared/crypto';

import {
  E2E_CALL_SIGN,
  E2E_DEVICE_KEY_PREFIX,
  E2E_DEVICE_SERIAL,
  E2E_PASSWORD,
  E2E_UNIT_CODE,
  E2E_USERNAME,
} from './constants';

/** Point de la trace, en minutes avant maintenant. */
type TracePoint = { minutesAgo: number; lat: number; lon: number; speedKmh: number };

/**
 * Une demi-heure de trajet, se terminant à l'instant présent : le véhicule
 * doit apparaître **en ligne** sur la carte (dernière position récente), et
 * l'historique doit avoir de quoi calculer distance et vitesses.
 */
const TRACE: readonly TracePoint[] = [
  { minutesAgo: 30, lat: 13.5, lon: 2.0, speedKmh: 45 },
  { minutesAgo: 20, lat: 13.51, lon: 2.01, speedKmh: 50 },
  { minutesAgo: 10, lat: 13.52, lon: 2.02, speedKmh: 40 },
  { minutesAgo: 0, lat: 13.53, lon: 2.03, speedKmh: 38 },
];

export async function setupFixtures(): Promise<void> {
  // Appelé ici, pas au chargement du module : `DATABASE_URL` n'est posée
  // dans `process.env` que par `loadRootEnv` (`global-setup.ts`), qui
  // s'exécute avant cette fonction mais après que ce module a fini de
  // s'importer — un `const db = getDb()` en tête de fichier la manquerait.
  const db = getDb();

  const unit = await db.unit.upsert({
    where: { code: E2E_UNIT_CODE },
    update: {},
    create: { code: E2E_UNIT_CODE, name: 'Unité — parcours de bout en bout' },
  });

  const passwordHash = await hashSecret(E2E_PASSWORD);
  await db.user.upsert({
    where: { username: E2E_USERNAME },
    update: {
      passwordHash,
      role: 'OPERATEUR',
      unitId: unit.id,
      isActive: true,
      // Remis à zéro à chaque exécution : un run précédent interrompu au
      // mauvais moment ne doit jamais verrouiller le suivant.
      mustChangePassword: false,
      failedLoginCount: 0,
      lockedUntil: null,
    },
    create: {
      username: E2E_USERNAME,
      passwordHash,
      fullName: 'Opérateur — parcours de bout en bout',
      role: 'OPERATEUR',
      unitId: unit.id,
      mustChangePassword: false,
    },
  });

  const vehicle = await db.vehicle.upsert({
    where: { callSign: E2E_CALL_SIGN },
    update: { unitId: unit.id, isActive: true },
    create: { callSign: E2E_CALL_SIGN, type: 'LEGER', unitId: unit.id },
  });

  const device = await db.device.upsert({
    where: { serial: E2E_DEVICE_SERIAL },
    update: { isRevoked: false },
    create: {
      serial: E2E_DEVICE_SERIAL,
      // Ce parcours authentifie un opérateur, jamais ce terminal — sa clé
      // n'a donc pas besoin d'en être une vraie.
      keyHash: await hashSecret('valeur-sans-objet-aucun-terminal-ne-s-authentifie-ici'),
      keyPrefix: E2E_DEVICE_KEY_PREFIX,
    },
  });

  await db.deviceAssignment.deleteMany({ where: { vehicleId: vehicle.id } });
  await db.deviceAssignment.create({
    data: {
      deviceId: device.id,
      vehicleId: vehicle.id,
      startedAt: new Date(Date.now() - 24 * 3_600_000),
    },
  });

  await db.$executeRaw`DELETE FROM positions WHERE device_id = ${device.id}::uuid`;
  await db.alert.deleteMany({ where: { vehicleId: vehicle.id } });

  const now = Date.now();
  for (const point of TRACE) {
    const at = new Date(now - point.minutesAgo * 60_000);

    await db.$executeRaw`SELECT "partitions"."ensure_positions_month"(${at}::timestamptz)`;
    await db.$executeRaw`
      INSERT INTO positions (
        device_id, device_time, server_time, geom, speed_kmh, heading_deg, battery_pct, ignition, seq
      ) VALUES (
        ${device.id}::uuid, ${at}::timestamptz, ${at}::timestamptz,
        ST_SetSRID(ST_MakePoint(${point.lon}, ${point.lat}), 4326)::geography,
        ${point.speedKmh}::real, 90, 12, true, 1
      )
      ON CONFLICT (device_id, device_time) DO NOTHING`;
  }

  // Batterie faible, cohérente avec celle des positions ci-dessus (12 %) —
  // c'est d'ailleurs elle qui la justifierait dans un système réel.
  await db.alert.create({
    data: {
      type: 'BATTERIE_FAIBLE',
      vehicleId: vehicle.id,
      severity: 'HAUTE',
      status: 'ACTIVE',
      triggeredAt: new Date(now - 5 * 60_000),
      context: { callSign: E2E_CALL_SIGN, batteryPct: 12 },
    },
  });
}

export async function closeFixturesConnection(): Promise<void> {
  await disconnectDb();
}
