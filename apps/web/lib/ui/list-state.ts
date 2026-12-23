/**
 * L'état d'une liste, et l'ordre dans lequel il se décide (TASKS.md 7.14).
 *
 * Quatre états, et c'est l'**ordre** qui est le sujet de ce module — pas les
 * états eux-mêmes. Une liste qui teste « est-elle vide ? » avant « est-elle en
 * cours de chargement ? » affiche « aucun véhicule dans votre périmètre »
 * pendant la seconde où la réponse arrive. Le message est faux, il est affirmatif,
 * et il apparaît exactement au moment où l'opérateur ouvre l'écran — c'est-à-dire
 * qu'il est lu.
 *
 * La règle tient en une phrase : **on ne dit « rien » que lorsqu'on sait**. Elle
 * est écrite ici une fois, éprouvée, et tous les répertoires de l'interface s'y
 * branchent au lieu de la réinventer chacun à leur façon.
 */
export type ListState =
  /** La réponse n'est pas encore arrivée : on ne sait pas ce qu'il y a. */
  | 'chargement'
  /** Elle n'arrivera pas : on ne sait toujours pas, mais on sait pourquoi. */
  | 'echec'
  /** Elle est arrivée, et elle est vide. C'est une information, pas un trou. */
  | 'vide'
  /** Il y a quelque chose à montrer. */
  | 'garni';

export type ListSituation = {
  /** Une requête est en cours et rien n'a encore été reçu. */
  readonly pending: boolean;
  /** La requête a échoué. */
  readonly failed: boolean;
  /** Nombre d'éléments à montrer, une fois filtrés. */
  readonly count: number;
};

/**
 * L'état à afficher.
 *
 * L'échec passe **avant** le chargement : une requête qui a échoué et qu'on
 * rejoue laisse `pending` vrai, et annoncer « chargement » masquerait l'échec
 * précédent — l'opérateur verrait tourner un indicateur sans jamais apprendre
 * que la dernière tentative a échoué.
 *
 * Le vide passe **après** les deux : c'est la règle du module.
 */
export function listState({ pending, failed, count }: ListSituation): ListState {
  if (failed) return 'echec';
  if (pending) return 'chargement';

  return count === 0 ? 'vide' : 'garni';
}
