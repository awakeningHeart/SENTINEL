// Flotte synthétique du test de charge (TASKS.md 4.6).
//
// Le seed livre douze véhicules ; la mesure en demande deux cents. L'outil
// crée donc les siens, et les retire — un test de charge qui laisserait
// derrière lui deux cents véhicules fantômes fausserait tous les instantanés
// de flotte suivants.
//
// Tout est préfixé `LOAD-` : le nettoyage n'a besoin d'aucune liste
// d'identifiants, et une course interrompue par Ctrl+C se rattrape à la
// suivante.
//
// **Les positions sont écrites directement en base**, sans passer par le
// service d'ingestion. Ce n'est pas un raccourci de confort : ce qui se mesure
// ici est la chaîne de diffusion — trigger, `pg_notify`, API, Socket.IO,
// client. Traverser HTTP et l'authentification par clé de terminal y ajouterait
// le temps d'Express et exigerait de provisionner deux cents clés argon2id, pour
// mesurer autre chose que ce que la phase 4 construit. La voie d'ingestion, elle,
// a ses propres tests (phase 1) et son propre simulateur.

import { randomUUID } from 'node:crypto';

import { getDb } from '@sentinel/db';
import { hashSecret } from '@sentinel/shared/crypto';

/** Préfixe commun à tout ce que cet outil crée. */
export const PREFIX = 'LOAD-';

/** Compte de service de la course, retiré avec le reste. */
export const USERNAME = 'loadtest';

export type SyntheticFleet = {
  /** Terminaux émetteurs, dans l'ordre de création. */
  deviceIds: string[];
  /** Unité de rattachement des postes connectés. */
  commandUnitId: string;
  /** Mot de passe du compte de service, tiré au sort à chaque course. */
  password: string;
};

/** Identifiant d'unité par code de seed. */
async function unitId(code: string): Promise<string> {
  const unit = await getDb().unit.findUnique({ where: { code }, select: { id: true } });
  if (!unit) throw new Error(`Seed absent (${code}) : lancer « pnpm db:seed ».`);

  return unit.id;
}

/**
 * Crée compte, véhicules, terminaux et affectations.
 *
 * Le compte de service porte le rôle `COMMANDANT` sur le groupement : il voit
 * les trois unités, donc tous les véhicules créés ici, et il passe par les
 * rooms d'unité — le chemin de diffusion le plus représentatif. Un `ADMIN`
 * mesurerait la room `global`, qui ne traverse pas la résolution de portée.
 *
 * `mustChangePassword` est faux, contrairement aux comptes du seed : le
 * handshake refuse un compte en attente de changement, et c'est bien ce qu'on
 * attend de lui.
 */
export async function provision(vehicleCount: number): Promise<SyntheticFleet> {
  const db = getDb();

  const [command, niamey, tillaberi] = await Promise.all([
    unitId('GN-CMD'),
    unitId('GN-NIA'),
    unitId('GN-TIL'),
  ]);

  // Tiré au sort à chaque course : aucun mot de passe fixe dans le dépôt, même
  // pour un compte éphémère (SECURITY.md §7).
  const password = `Charge-${randomUUID()}`;
  const passwordHash = await hashSecret(password);

  await db.user.upsert({
    where: { username: USERNAME },
    create: {
      username: USERNAME,
      fullName: 'Compte de test de charge',
      role: 'COMMANDANT',
      unitId: command,
      passwordHash,
      mustChangePassword: false,
    },
    update: {
      passwordHash,
      mustChangePassword: false,
      isActive: true,
      // Une course interrompue peut laisser le compte verrouillé ; le
      // déverrouiller ici évite un échec incompréhensible à la course suivante.
      failedLoginCount: 0,
      lockedUntil: null,
    },
  });

  await removeFleet();

  const suffixes = Array.from({ length: vehicleCount }, (_, index) =>
    String(index + 1).padStart(4, '0'),
  );

  // Créations en lot : deux cents allers-retours par table rendraient la mise
  // en place plus longue que la mesure elle-même.
  await db.vehicle.createMany({
    data: suffixes.map((suffix, index) => ({
      callSign: `${PREFIX}${suffix}`,
      type: 'LEGER' as const,
      // Réparti sur deux unités : la diffusion groupe par unité, et une flotte
      // entière dans une seule room ne l'éprouverait pas.
      unitId: index % 2 === 0 ? niamey : tillaberi,
    })),
  });

  await db.device.createMany({
    data: suffixes.map((suffix) => ({
      serial: `${PREFIX}${suffix}`,
      // Aucun terminal ne s'authentifie ici : les positions sont écrites
      // directement. Une empreinte factice vaut mieux qu'une vraie clé qui
      // traînerait en base après la course.
      keyHash: 'sans objet : aucune authentification de terminal',
      keyPrefix: `LT${suffix.padStart(6, '0')}`,
    })),
  });

  const [vehicles, devices] = await Promise.all([
    db.vehicle.findMany({
      where: { callSign: { startsWith: PREFIX } },
      select: { id: true, callSign: true },
      orderBy: { callSign: 'asc' },
    }),
    db.device.findMany({
      where: { serial: { startsWith: PREFIX } },
      select: { id: true, serial: true },
      orderBy: { serial: 'asc' },
    }),
  ]);

  if (vehicles.length !== devices.length) {
    throw new Error(
      `flotte incohérente : ${vehicles.length} véhicules pour ${devices.length} terminaux`,
    );
  }

  const startedAt = new Date(Date.now() - 24 * 60 * 60 * 1_000);

  // Appariés par leur suffixe commun, les deux listes étant triées de la même
  // façon. Un appariement par position sans tri dépendrait de l'ordre de
  // restitution de PostgreSQL, qui ne promet rien.
  const assignments = devices.map((device, index) => {
    const vehicle = vehicles[index];
    if (vehicle === undefined) throw new Error(`aucun véhicule pour ${device.serial}`);

    return { deviceId: device.id, vehicleId: vehicle.id, startedAt };
  });

  await db.deviceAssignment.createMany({ data: assignments });

  const deviceIds = devices.map((device) => device.id);

  // La partition du mois doit exister avant la première écriture.
  await db.$executeRaw`SELECT "partitions"."ensure_positions_month"(${new Date()}::timestamptz)`;

  return { deviceIds, commandUnitId: command, password };
}

/** Retire véhicules, terminaux et positions de la course. */
export async function removeFleet(): Promise<void> {
  const db = getDb();

  // Les positions d'abord : elles référencent les terminaux, et la table n'est
  // pas en cascade — c'est délibéré, une position ne disparaît pas parce qu'un
  // équipement est retiré du parc.
  await db.$executeRaw`
    DELETE FROM positions
    WHERE device_id IN (SELECT id FROM devices WHERE serial LIKE ${`${PREFIX}%`})`;

  await db.deviceAssignment.deleteMany({
    where: { device: { serial: { startsWith: PREFIX } } },
  });
  await db.device.deleteMany({ where: { serial: { startsWith: PREFIX } } });
  await db.vehicle.deleteMany({ where: { callSign: { startsWith: PREFIX } } });
}

/** Retire la flotte et le compte de service. */
export async function cleanup(): Promise<void> {
  await removeFleet();
  await getDb().user.deleteMany({ where: { username: USERNAME } });
}
