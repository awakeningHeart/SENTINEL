// Préparation commune aux tests d'intégration.
//
// Deux responsabilités, et pas une de plus : rendre `DATABASE_URL` disponible,
// et échouer tôt avec un message actionnable si la base n'est pas joignable.
// Un test d'intégration qui se saute tout seul faute de base donnerait
// l'illusion d'une couverture.

import { getDb, disconnectDb } from '@sentinel/db';

export async function setup(): Promise<void> {
  // Vitest ne lit pas `.env` ; les applications le chargent via
  // `tsx --env-file`. Ici, c'est au lanceur de tests de le faire.
  if (process.env['DATABASE_URL'] === undefined) {
    process.loadEnvFile();
  }

  try {
    await getDb().$queryRaw`SELECT 1`;
  } catch (error) {
    throw new Error(
      "PostgreSQL est injoignable : les tests d'intégration ne peuvent pas tourner.\n" +
        '  1. pnpm db:up\n' +
        '  2. pnpm db:deploy\n' +
        '  3. pnpm db:seed',
      { cause: error },
    );
  }

  const applied = await getDb().$queryRaw<{ trigger_name: string }[]>`
    SELECT DISTINCT trigger_name FROM information_schema.triggers
    WHERE trigger_name IN (
      'positions_resolve_vehicle', 'positions_notify_new',
      'positions_touch_device',
      'audit_log_no_update', 'audit_log_no_delete'
    )`;

  // Sans ces triggers, les tests passeraient à côté de tout ce qu'ils sont
  // censés vérifier : rattachement au véhicule, publication temps réel,
  // fraîcheur des terminaux (TASKS.md 3.8), et caractère inaltérable du journal
  // d'audit (SECURITY.md §6).
  const missing = [
    'positions_resolve_vehicle',
    'positions_notify_new',
    'positions_touch_device',
    'audit_log_no_update',
    'audit_log_no_delete',
  ].filter((name) => !applied.some((row) => row.trigger_name === name));

  if (missing.length > 0) {
    throw new Error(
      `Migrations incomplètes (${missing.join(', ')} absent) : lancer « pnpm db:deploy ».`,
    );
  }
}

export async function teardown(): Promise<void> {
  await disconnectDb();
}
