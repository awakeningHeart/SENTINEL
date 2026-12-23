import { VEHICLE_STATUSES, vehicleStatus } from '@sentinel/shared';
import type { FleetVehicle, VehicleStatus } from '@sentinel/shared';

/**
 * Palette des statuts sur la carte.
 *
 * Les valeurs sont celles des jetons de `globals.css` (`--sentinel-ok`,
 * `--sentinel-warn`, `--sentinel-alert`, `--sentinel-idle`) **du thème
 * sombre**, recopiées ici plutôt que lues dans la feuille de style. Ce n'est
 * pas un oubli :
 *
 * - le fond de carte n'existe qu'en une teinte — le camouflage olive de
 *   `sentinel-dark.json`. Des marqueurs qui suivraient le thème clair de
 *   l'interface deviendraient illisibles sur des tuiles restées olive ;
 * - MapLibre veut des couleurs concrètes dans ses expressions, pas des
 *   `var(--…)` : la feuille de style ne l'atteint pas.
 *
 * Le jour où un `sentinel-light.json` existera, c'est ce tableau qui
 * basculera, et le commentaire aura servi à ne pas chercher ailleurs.
 */
export const STATUS_COLORS: Record<VehicleStatus, string> = {
  EN_LIGNE: '#7fb347',
  RETARD: '#e0a83c',
  PERDU: '#d9534a',
  PANNE: '#767355',
};

/** Libellés de la légende (PRD.md §2 F2). */
export const STATUS_LABELS: Record<VehicleStatus, string> = {
  EN_LIGNE: 'En ligne',
  RETARD: 'Retard',
  PERDU: 'Liaison perdue',
  PANNE: 'Hors service',
};

/**
 * Ordre d'importance d'un statut dans un amas.
 *
 * Un amas prend la couleur du **pire** statut qu'il contient : sans cela, un
 * véhicule en liaison perdue disparaîtrait derrière onze véhicules verts au
 * moment précis où il faut le voir. `PANNE` vient en dernier, après
 * `EN_LIGNE` : un amas où roulent des véhicules et où un autre est au garage
 * n'a pas à s'afficher en gris — le gris dit « rien à attendre d'ici », ce qui
 * serait faux.
 */
export const STATUS_PRIORITY: readonly VehicleStatus[] = ['PERDU', 'RETARD', 'EN_LIGNE', 'PANNE'];

/** Nom d'image du marqueur. Deux familles : avec cap, sans cap. */
export function iconFor(status: VehicleStatus, hasHeading: boolean): string {
  return `vehicule-${status.toLowerCase()}${hasHeading ? '-cap' : ''}`;
}

/** Toutes les images à enregistrer auprès de la carte. */
export function allIcons(): readonly { id: string; status: VehicleStatus; heading: boolean }[] {
  return VEHICLE_STATUSES.flatMap((status) => [
    { id: iconFor(status, false), status, heading: false },
    { id: iconFor(status, true), status, heading: true },
  ]);
}

/**
 * Âge de la position d'un véhicule, vieilli du temps écoulé depuis
 * l'instantané.
 *
 * `elapsedMs` se mesure **sur l'horloge du poste seule** : instant courant
 * moins instant de réception de l'instantané. Ni `generatedAt` ni `deviceTime`
 * n'entrent dans le calcul, et c'est délibéré — les comparer à `Date.now()`
 * reviendrait à supposer les deux horloges alignées. Elles ne le sont pas
 * forcément, et une dérive de dix minutes ferait passer toute la flotte en
 * rouge sur un poste dont la date est fausse.
 *
 * L'âge rendu par le serveur, lui, est une différence calculée côté serveur :
 * il est juste. On ne fait que lui ajouter du temps écoulé.
 */
export function ageAt(vehicle: FleetVehicle, elapsedMs: number): number | null {
  const base = vehicle.lastPosition?.ageMs;
  if (base === undefined) return null;
  return base + Math.max(0, elapsedMs);
}

/**
 * Statut recalculé à l'instant courant.
 *
 * C'est ce que prévoit `@sentinel/shared/fleet` : « l'interface le recalcule
 * entre deux trames pour faire vieillir un marqueur sans attendre une réponse
 * du serveur ». Un marqueur qui resterait vert vingt minutes après la dernière
 * trame, faute d'avoir rechargé, mentirait — et c'est exactement le cas où il
 * ne faut pas mentir, celui de la liaison qui vient de tomber.
 */
export function statusAt(vehicle: FleetVehicle, elapsedMs: number): VehicleStatus {
  return vehicleStatus({ isActive: vehicle.isActive, positionAgeMs: ageAt(vehicle, elapsedMs) });
}
