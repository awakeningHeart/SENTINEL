import type { FleetSnapshot, FleetVehicle, VehicleStatus, VehicleType } from '@sentinel/shared';

import { formatAge, formatSpeed } from '../format';
import { ageAt, iconFor, statusAt } from './status';

/**
 * Propriétés portées par un marqueur.
 *
 * Toutes scalaires, et c'est une contrainte, pas un choix : les expressions
 * MapLibre lisent des nombres, des chaînes et des booléens. Un objet imbriqué
 * y serait invisible — `['get', 'lastPosition']` ne sait pas descendre.
 *
 * `headingDeg` vaut `0` quand le cap est inconnu, et `cap` dit lequel des deux
 * cas on est. Sans ce second champ, un véhicule arrêté cap inconnu et un
 * véhicule roulant plein nord seraient dessinés identiques.
 */
export type VehicleProperties = {
  readonly vehicleId: string;
  readonly callSign: string;
  readonly type: VehicleType;
  readonly unitId: string;
  readonly status: VehicleStatus;
  readonly cap: boolean;
  readonly headingDeg: number;
  readonly ageMs: number;
  readonly icone: string;
  /** Texte affiché sous le marqueur. */
  readonly libelle: string;
};

/*
 * `coordinates` et `features` sont des tableaux **modifiables**, seule entorse
 * au `readonly` qui règne ailleurs. Ce n'est pas un relâchement : ces objets
 * sont des documents GeoJSON destinés à MapLibre, dont les types déclarent des
 * tableaux mutables. Les figer obligerait à recopier en profondeur deux cents
 * entrées à chaque battement, ou à mentir par une assertion de type. Rien ici
 * ne les modifie — ils sont construits puis transmis.
 */
export type VehicleFeature = {
  readonly type: 'Feature';
  readonly id: number;
  readonly geometry: { readonly type: 'Point'; readonly coordinates: [number, number] };
  readonly properties: VehicleProperties;
};

export type FleetFeatureCollection = {
  readonly type: 'FeatureCollection';
  readonly features: VehicleFeature[];
};

/** Sous ce seuil, un véhicule ne roule pas : c'est de la dérive GPS. */
const MOVING_ABOVE_KMH = 2;

/**
 * Libellé du marqueur.
 *
 * Deux lignes au plus, et la seconde change de sujet selon ce qu'il y a à
 * savoir. Liaison bonne et véhicule en marche : la **vitesse**, comme au
 * design — c'est ce qu'on lit pour voir qui progresse. Liaison dégradée :
 * l'**âge** de la trame, qui prend le pas sur tout le reste ; afficher
 * « 68 km/h » sous un marqueur muet depuis un quart d'heure dirait au présent
 * ce qu'on ne sait plus. Véhicule à l'arrêt : l'indicatif seul.
 *
 * Ce dernier cas n'est pas une omission mais la mise à l'échelle du design,
 * qui compte six véhicules quand SENTINEL en porte deux cents : « 0 km/h »
 * répété sur cinquante marqueurs à l'arrêt serait du bruit, et c'est
 * précisément ce bruit qui cacherait les trois lignes qui comptent.
 */
function labelOf(
  callSign: string,
  status: VehicleStatus,
  ageMs: number | null,
  speedKmh: number | null,
): string {
  if (status !== 'EN_LIGNE' && ageMs !== null) return `${callSign}\n${formatAge(ageMs)}`;
  if (speedKmh === null || speedKmh <= MOVING_ABOVE_KMH) return callSign;

  return `${callSign}\n${formatSpeed(speedKmh)}`;
}

/**
 * Instantané de flotte en couche de points.
 *
 * Les véhicules sans position connue sont **écartés** : il n'y a pas de
 * coordonnées où les mettre, et les poser au centre de la carte inventerait
 * une position. Ils restent lisibles par `withoutPosition`, que le panneau
 * flotte (tâche 7.4) affichera à part.
 *
 * `elapsedMs` est le temps écoulé depuis la réception de l'instantané : c'est
 * lui qui fait vieillir les statuts entre deux requêtes.
 */
export function fleetToFeatures(
  snapshot: FleetSnapshot,
  elapsedMs: number,
): FleetFeatureCollection {
  const features: VehicleFeature[] = [];

  snapshot.vehicles.forEach((vehicle, index) => {
    const position = vehicle.lastPosition;
    if (position === null) return;

    const status = statusAt(vehicle, elapsedMs);
    const age = ageAt(vehicle, elapsedMs);
    const cap = position.headingDeg !== null;

    features.push({
      type: 'Feature',
      // Un identifiant numérique est exigé par `feature-state`, dont se
      // servira la sélection synchronisée de la tâche 7.4. L'index de
      // l'instantané suffit : il est stable le temps d'un rendu, et
      // `vehicleId` reste dans les propriétés pour tout le reste.
      id: index,
      geometry: { type: 'Point', coordinates: [position.lon, position.lat] },
      properties: {
        vehicleId: vehicle.vehicleId,
        callSign: vehicle.callSign,
        type: vehicle.type,
        unitId: vehicle.unitId,
        status,
        cap,
        headingDeg: position.headingDeg ?? 0,
        ageMs: age ?? 0,
        icone: iconFor(status, cap),
        libelle: labelOf(vehicle.callSign, status, age, position.speedKmh),
      },
    });
  });

  return { type: 'FeatureCollection', features };
}

/** Véhicules dont aucune trame n'est jamais arrivée. */
export function withoutPosition(snapshot: FleetSnapshot): readonly FleetVehicle[] {
  return snapshot.vehicles.filter((vehicle) => vehicle.lastPosition === null);
}

/**
 * Emprise de la flotte, ou `null` si rien n'est plaçable.
 *
 * Rendue en `[ouest, sud, est, nord]`, la forme qu'attend `fitBounds`.
 * Aucun traitement de l'antiméridien : la flotte d'un centre d'opérations
 * tient dans une région, et un cas qui ne se produira pas n'a pas à être codé
 * — il serait faux sans qu'on puisse s'en rendre compte.
 */
export function fleetBounds(
  collection: FleetFeatureCollection,
): [number, number, number, number] | null {
  if (collection.features.length === 0) return null;

  let west = 180;
  let south = 90;
  let east = -180;
  let north = -90;

  for (const feature of collection.features) {
    const [lon, lat] = feature.geometry.coordinates;
    west = Math.min(west, lon);
    east = Math.max(east, lon);
    south = Math.min(south, lat);
    north = Math.max(north, lat);
  }

  return [west, south, east, north];
}
