// Itinéraires prédéfinis.
//
// Décrits en écarts de degrés depuis le centre de la zone, et non en
// coordonnées absolues : `--center` déplace toute la flotte sans rien
// réécrire ici. Par défaut, ce centre est Niamey (13.51 N, 2.11 E).
//
// Les quatre boucles tiennent dans la zone `AUTORISEE` posée par le seed
// (2.00–2.28 E, 13.42–13.62 N) : en régime nominal, aucun véhicule n'en sort,
// et un franchissement observé sur la carte est donc un vrai franchissement.

import type { Point } from './geo';

export type Route = {
  name: string;
  /** Écarts (latitude, longitude) depuis le centre, en degrés. */
  offsets: [number, number][];
  /** Vitesse de croisière, en km/h. */
  cruiseKmh: number;
};

export const ROUTES: Route[] = [
  {
    name: 'Rocade nord',
    cruiseKmh: 55,
    offsets: [
      [0.02, -0.04],
      [0.06, -0.02],
      [0.07, 0.03],
      [0.04, 0.06],
      [0.0, 0.04],
      [-0.01, -0.01],
    ],
  },
  {
    name: 'Axe du fleuve',
    cruiseKmh: 40,
    offsets: [
      [-0.05, -0.06],
      [-0.02, -0.03],
      [0.0, 0.0],
      [0.02, 0.03],
      [0.05, 0.07],
      [0.02, 0.04],
    ],
  },
  {
    name: 'Boucle sud',
    cruiseKmh: 35,
    offsets: [
      [-0.02, 0.0],
      [-0.06, 0.02],
      [-0.07, -0.02],
      [-0.05, -0.05],
      [-0.01, -0.03],
    ],
  },
  {
    name: 'Liaison est',
    cruiseKmh: 70,
    offsets: [
      [0.0, 0.02],
      [0.01, 0.08],
      [-0.02, 0.12],
      [0.01, 0.08],
      [0.0, 0.02],
    ],
  },
];

/** Développe un itinéraire en points absolus autour du centre demandé. */
export function materialize(route: Route, center: Point): Point[] {
  return route.offsets.map(([dLat, dLon]) => ({
    lat: center.lat + dLat,
    lon: center.lon + dLon,
  }));
}
