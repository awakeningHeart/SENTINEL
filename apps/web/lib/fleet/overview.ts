import type { FleetVehicle } from '@sentinel/shared';

import { ageAt, statusAt } from '../map/status';

/**
 * Ce que le tableau de bord dit de la flotte, en une passe (design SITAC v2,
 * § « Aperçu de la situation »).
 *
 * Toutes les figures viennent du **même** instantané et du **même** temps
 * écoulé : les compter séparément, dans quatre composants, produirait quatre
 * réponses vraies à des instants différents — quatre en mouvement, six en
 * mission, et une somme fausse sur le même écran.
 *
 * La maquette classait en « en mouvement / immobiles / hors ligne » à partir
 * d'un état inventé. Ici le classement repose sur ce que le système sait
 * vraiment : le statut de liaison recalculé à l'instant courant (`statusAt`) et
 * la vitesse de la dernière trame. Un véhicule dont la liaison est perdue n'est
 * **ni** en mouvement **ni** immobile — on ne sait pas ce qu'il fait, et c'est
 * précisément ce que « hors ligne » veut dire.
 */
export type FleetOverview = {
  /** Véhicules en service, hors matériel retiré (`PANNE`). */
  readonly tracked: number;
  readonly moving: number;
  readonly still: number;
  readonly offline: number;
  /** Véhicules dont la liaison est bonne — le compteur de la barre d'état. */
  readonly online: number;
  /** Moyenne des vitesses des seuls véhicules en mouvement, en km/h. */
  readonly averageSpeedKmh: number | null;
  /** Âge de la trame la plus fraîche de toute la flotte. */
  readonly freshestAgeMs: number | null;
};

/** Un véhicule roule si sa dernière trame le dit — un point sous 2 km/h est du bruit GPS. */
const MOVING_ABOVE_KMH = 2;

export function overviewOf(vehicles: readonly FleetVehicle[], elapsedMs: number): FleetOverview {
  let moving = 0;
  let still = 0;
  let offline = 0;
  let online = 0;
  let tracked = 0;
  let speedSum = 0;
  let freshest: number | null = null;

  for (const vehicle of vehicles) {
    const status = statusAt(vehicle, elapsedMs);

    // Le matériel retiré du service ne compte dans aucune colonne : il n'est
    // pas « hors ligne », il n'est pas déployé.
    if (status === 'PANNE') continue;
    tracked += 1;

    const age = ageAt(vehicle, elapsedMs);
    if (age !== null && (freshest === null || age < freshest)) freshest = age;

    if (status === 'PERDU') {
      offline += 1;
      continue;
    }

    if (status === 'EN_LIGNE') online += 1;

    const speed = vehicle.lastPosition?.speedKmh ?? 0;
    if (speed > MOVING_ABOVE_KMH) {
      moving += 1;
      speedSum += speed;
    } else {
      still += 1;
    }
  }

  return {
    tracked,
    moving,
    still,
    offline,
    online,
    averageSpeedKmh: moving === 0 ? null : speedSum / moving,
    freshestAgeMs: freshest,
  };
}

/**
 * Répartition en pourcentages entiers dont la somme fait exactement 100.
 *
 * Trois arrondis indépendants donnent 33 / 33 / 33 ou 34 / 33 / 34 : sur un
 * anneau, il manque ou il déborde un secteur. La dernière part prend donc le
 * reste — c'est la seule qui n'est pas arrondie, et c'est invisible à l'œil.
 */
export function sharesOf(overview: FleetOverview): {
  readonly moving: number;
  readonly still: number;
  readonly offline: number;
} {
  if (overview.tracked === 0) return { moving: 0, still: 0, offline: 0 };

  const moving = Math.round((overview.moving / overview.tracked) * 100);
  const still = Math.round((overview.still / overview.tracked) * 100);

  return { moving, still, offline: Math.max(0, 100 - moving - still) };
}
