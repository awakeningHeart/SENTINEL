// Lecture de l'arborescence des unités.
//
// Une seule requête, récursive, exécutée en SQL brut : Prisma ne sait pas
// exprimer une descente d'arbre, et l'alternative — une requête par niveau
// depuis le code — multiplierait les allers-retours et rendrait la profondeur
// de l'organigramme visible dans les temps de réponse.

import { getDb } from '@sentinel/db';

import type { DescendantUnitIds } from './visible-units';

/**
 * Identifiants de l'unité et de toutes ses sous-unités, à toute profondeur.
 *
 * `UNION` et non `UNION ALL` : la clause déduplique, ce qui fait terminer la
 * récursion même si l'arbre contient un cycle. Le schéma n'en interdit pas —
 * une unité peut être déclarée parente d'une de ses ancêtres par une écriture
 * maladroite — et un cycle ferait tourner un `UNION ALL` jusqu'à épuisement de
 * la mémoire du serveur. C'est un contrôle de robustesse, pas une optimisation.
 */
export const descendantUnitIds: DescendantUnitIds = async (
  rootUnitId: string,
): Promise<readonly string[]> => {
  const rows = await getDb().$queryRaw<{ id: string }[]>`
    WITH RECURSIVE subtree AS (
      SELECT id FROM units WHERE id = ${rootUnitId}::uuid
      UNION
      SELECT child.id
      FROM units child
      JOIN subtree parent ON child.parent_id = parent.id
    )
    SELECT id FROM subtree`;

  return rows.map((row) => row.id);
};
