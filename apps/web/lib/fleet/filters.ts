import { VEHICLE_STATUSES } from '@sentinel/shared';
import type { FleetVehicle, VehicleStatus, VehicleType } from '@sentinel/shared';

import { statusAt } from '../map/status';

export type FleetFilters = {
  /** Texte saisi. Comparé à l'indicatif seul. */
  readonly search: string;
  /** Statuts retenus. **Vide = aucun filtre**, jamais « aucun véhicule ». */
  readonly statuses: readonly VehicleStatus[];
  readonly types: readonly VehicleType[];
  readonly unitIds: readonly string[];
};

export const NO_FILTERS: FleetFilters = {
  search: '',
  statuses: [],
  types: [],
  unitIds: [],
};

/**
 * Une liste vide vaut « tout », pas « rien ».
 *
 * C'est le choix le moins surprenant : décocher le dernier statut d'un filtre
 * doit rendre la flotte entière, pas vider l'écran. L'inverse produit un
 * panneau vide dont l'opérateur ne comprend pas la cause — et sur une console
 * de veille, un panneau vide se lit « aucun véhicule », ce qui serait faux.
 */
function retains<T>(selected: readonly T[], value: T): boolean {
  return selected.length === 0 || selected.includes(value);
}

/**
 * Bornes des diacritiques combinants, en points de code.
 *
 * Écrites en nombres plutôt qu'en classe de caractères : une plage écrite
 * en séquences d'échappement se relit mal, et certains éditeurs
 * recomposent les caractères en enregistrant — ce qui la rendrait
 * silencieusement fausse. La comparaison de codes, elle, ne se déforme
 * pas. Même raisonnement que dans `lib/redirect.ts`.
 */
const NFD_FORM = 'NFD';
const COMBINING_FIRST = 0x0300;
const COMBINING_LAST = 0x036f;

/**
 * Forme comparable d'un texte : sans accent, sans casse, sans espaces
 * superflus.
 *
 * `NFD` décompose les caractères accentués en lettre + diacritique, que la
 * plage `U+0300–U+036F` retire ensuite. Sans cela, chercher « citerne »
 * manquerait « Citérne » — et surtout, un opérateur qui tape vite ne met pas
 * les accents.
 */
export function normalize(text: string): string {
  const decomposed = text.normalize(NFD_FORM);

  let stripped = '';
  for (const char of decomposed) {
    const code = char.codePointAt(0) ?? 0;
    if (code < COMBINING_FIRST || code > COMBINING_LAST) stripped += char;
  }

  return stripped.trim().toLowerCase();
}

/**
 * Applique les filtres, statut **recalculé** à l'instant courant.
 *
 * Le statut du filtre est celui que la carte affiche, pas celui qu'avait
 * l'instantané à sa génération. Prendre `vehicle.status` ferait diverger la
 * liste et la carte au bout de cinq minutes : un marqueur passé en ambre
 * resterait classé « en ligne » dans le panneau, et filtrer sur RETARD ne le
 * remonterait pas.
 */
export function applyFilters(
  vehicles: readonly FleetVehicle[],
  filters: FleetFilters,
  elapsedMs: number,
): readonly FleetVehicle[] {
  const needle = normalize(filters.search);

  return vehicles.filter((vehicle) => {
    if (needle !== '' && !normalize(vehicle.callSign).includes(needle)) return false;
    if (!retains(filters.types, vehicle.type)) return false;
    if (!retains(filters.unitIds, vehicle.unitId)) return false;

    return retains(filters.statuses, statusAt(vehicle, elapsedMs));
  });
}

/** Effectif par statut, sur la flotte entière — jamais sur la liste filtrée. */
export function countByStatus(
  vehicles: readonly FleetVehicle[],
  elapsedMs: number,
): Record<VehicleStatus, number> {
  const counts = Object.fromEntries(VEHICLE_STATUSES.map((status) => [status, 0])) as Record<
    VehicleStatus,
    number
  >;

  for (const vehicle of vehicles) counts[statusAt(vehicle, elapsedMs)] += 1;

  return counts;
}

/**
 * Ordre d'affichage : l'indicatif, alphabétiquement.
 *
 * Et non par gravité, bien que ce soit tentant. Une liste triée par statut se
 * réordonne toute seule au fil des minutes — un véhicule bascule en RETARD et
 * saute six lignes plus haut, sous le curseur de quelqu'un qui s'apprêtait à
 * cliquer ailleurs. La gravité est atteinte autrement, par les compteurs de
 * statut qui servent de filtres en un clic.
 *
 * `localeCompare` avec `numeric` pour que `NIA-2` précède `NIA-10`, ce qu'un
 * tri de chaînes fait l'inverse.
 */
export function sortForDisplay(vehicles: readonly FleetVehicle[]): readonly FleetVehicle[] {
  return [...vehicles].sort((a, b) =>
    a.callSign.localeCompare(b.callSign, 'fr', { numeric: true, sensitivity: 'base' }),
  );
}

/** Un filtre est-il actif ? Sert à proposer « tout afficher ». */
export function isFiltered(filters: FleetFilters): boolean {
  return (
    filters.search.trim() !== '' ||
    filters.statuses.length > 0 ||
    filters.types.length > 0 ||
    filters.unitIds.length > 0
  );
}

/** Ajoute ou retire une valeur d'une sélection multiple. */
export function toggle<T>(selected: readonly T[], value: T): readonly T[] {
  return selected.includes(value)
    ? selected.filter((item) => item !== value)
    : [...selected, value];
}
