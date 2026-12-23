// Échelle d'urgence, commune à la messagerie et aux alertes.
//
// Les quatre mots sont ceux de PRD.md : §2 F4 les emploie comme priorités de
// message, §2 F5 comme sévérités d'alerte. Une seule échelle, donc, et une
// seule liste — deux vocabulaires parallèles obligeraient l'interface à tenir
// deux codes couleur pour la même idée, et l'opérateur à les distinguer.
//
// Redéclarée ici plutôt qu'importée de `@sentinel/db` : ce paquet est la source
// de vérité partagée et ne peut pas dépendre de celui qui dépend de lui. Un test
// de `@sentinel/db` vérifie que les deux listes coïncident.

/** De la moins urgente à la plus urgente : l'ordre porte du sens. */
export const SEVERITIES = ['BASSE', 'NORMALE', 'HAUTE', 'URGENTE'] as const;
export type Severity = (typeof SEVERITIES)[number];

/**
 * Rang d'une sévérité, pour comparer et trier.
 *
 * Une fonction plutôt qu'un `indexOf` recopié à chaque usage : trier des alertes
 * par urgence est demandé par PRD.md §2 F5 (« une console noyée d'alertes est
 * une console ignorée »), et un tri alphabétique — le réflexe — placerait
 * `BASSE` avant `URGENTE`.
 */
export function severityRank(severity: Severity): number {
  return SEVERITIES.indexOf(severity);
}
