// Point d'entrée unique de `@sentinel/db` : le schéma, les types générés et
// l'accès à la base.
//
// Aucune application n'instancie `PrismaClient` elle-même. Une instance par
// processus, pas une par module : chaque client ouvre son propre pool de
// connexions, et un pool par import saturerait PostgreSQL en développement,
// où `tsx watch` recharge le code à chaque sauvegarde.
//
// `/index.js` explicite, pas un import de répertoire (TASKS.md 8.5) : `tsx`
// (api, ingest) résout `./generated/client` tout seul, mais le chargeur ESM
// de Playwright (`tools/e2e`), plus strict, refuse un import de répertoire
// sans extension — « Directory import ... is not supported ». Le chemin
// explicite fonctionne partout, tsx compris.

import { PrismaClient } from './generated/client/index.js';

export { Prisma, PrismaClient } from './generated/client/index.js';
export type {
  Alert,
  AlertRule,
  AlertStatus,
  AlertType,
  Annotation,
  AnnotationKind,
  AuditLog,
  DeadLetter,
  Device,
  DeviceAssignment,
  Direction,
  Geofence,
  GeofenceKind,
  Message,
  MessageCode,
  MessageStatus,
  Position,
  RefreshToken,
  Role,
  Severity,
  Unit,
  User,
  Vehicle,
  VehicleDailyStat,
  VehicleLastPosition,
  VehicleType,
} from './generated/client/index.js';

/**
 * Cache de l'instance, porté par `globalThis`.
 *
 * Le rechargement à chaud réévalue ce module sans redémarrer le processus :
 * une variable de module repartirait à zéro et laisserait le pool précédent
 * ouvert, jusqu'à épuisement des connexions.
 */
const cache = globalThis as typeof globalThis & { __sentinelPrisma?: PrismaClient };

/**
 * Client Prisma du processus, créé à la première utilisation.
 *
 * Volontairement paresseux : construire le client lit `DATABASE_URL`, ce qui
 * ferait échouer à l'import tout module n'ayant pas besoin de la base — un
 * test de schéma, par exemple.
 */
export function getDb(): PrismaClient {
  cache.__sentinelPrisma ??= new PrismaClient({
    // Ni `query` ni `info` : une requête sur `positions` contient des
    // coordonnées, qu'il ne faut pas journaliser à ce niveau.
    log: ['warn', 'error'],
  });

  return cache.__sentinelPrisma;
}

/** Ferme le pool. À appeler à l'arrêt d'un service et en fin de suite de tests. */
export async function disconnectDb(): Promise<void> {
  const client = cache.__sentinelPrisma;
  if (!client) return;

  cache.__sentinelPrisma = undefined;
  await client.$disconnect();
}
