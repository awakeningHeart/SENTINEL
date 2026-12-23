// Portée par unité dans les requêtes SQL brutes.
//
// Les lectures géographiques sont écrites en SQL : elles ne
// peuvent pas composer `unitScopeFilter`, qui produit un `where` Prisma. Ce
// fichier est le pont, et il est **bâti sur** `unitScopeArray` plutôt qu'à côté
// de lui — la portée continue de se calculer en un seul endroit (TASKS.md 2.4).
//
// La colonne est passée en `Prisma.Sql` et non en chaîne : une signature
// `(scope, column: string)` inviterait à y faire passer un nom de colonne venu
// d'un paramètre de requête, et il n'y aurait plus rien pour l'en empêcher.
// Ici, seul du SQL écrit à la main peut occuper cette place.

import { Prisma } from '@sentinel/db';

import type { UnitScope } from './visible-units';
import { unitScopeArray } from './visible-units';

/**
 * Fragment `WHERE` restreignant une colonne d'unité à la portée.
 *
 * ```ts
 * const rows = await db.$queryRaw`
 *   SELECT ... FROM vehicles v
 *   WHERE ${unitScopeSql(scope, Prisma.sql`v.unit_id`)}`;
 * ```
 *
 * Trois cas, et le troisième n'est pas théorique : `FALSE` couvre une portée
 * vide. Un `IN ()` serait une erreur de syntaxe PostgreSQL, et le réflexe de
 * « ne rien ajouter » quand la liste est vide rendrait la requête **non
 * filtrée** — exactement l'inverse de ce qui est demandé.
 */
export function unitScopeSql(scope: UnitScope, column: Prisma.Sql): Prisma.Sql {
  const unitIds = unitScopeArray(scope);

  if (unitIds === null) return Prisma.sql`TRUE`;
  if (unitIds.length === 0) return Prisma.sql`FALSE`;

  // `::uuid` sur chaque paramètre : Prisma les envoie en `text`, et PostgreSQL
  // refuse `uuid = text` sans conversion explicite — « operator does not
  // exist ». Le cast est porté ici, une fois, plutôt que rappelé dans chaque
  // requête qui composera ce fragment.
  return Prisma.sql`${column} IN (${Prisma.join(unitIds.map((id) => Prisma.sql`${id}::uuid`))})`;
}

/**
 * Même fragment, pour une colonne d'unité nullable.
 *
 * Une zone de géorepérage sans unité vaut pour toute la flotte (PRD.md §2 F5,
 * `Geofence.unitId` nullable) : elle doit rester visible de tous. Sans ce
 * second helper, `unit_id IN (...)` l'écarterait — un `NULL` ne satisfait
 * aucune comparaison — et la zone interdite commune disparaîtrait des cartes de
 * toutes les unités sauf, par accident, d'aucune.
 */
export function unitScopeOrGlobalSql(scope: UnitScope, column: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(${column} IS NULL OR ${unitScopeSql(scope, column)})`;
}
