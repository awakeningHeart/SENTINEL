import type { PositionPoint } from '@sentinel/shared';
import type { GeoJSONSourceSpecification, LayerSpecification } from 'maplibre-gl';

import { boundsOf } from '../geofences/geometry';
import type { Bounds, LngLat } from '../geofences/geometry';
import type { Frame } from '../history/replay';
import { markerImage } from './icons';

/** Sources de l'écran d'historique. */
export const TRACK_SOURCE = 'trace';
export const REPLAY_SOURCE = 'rejeu';

export const TRACK_LAYERS = {
  line: 'trace-ligne',
  bounds: 'trace-bornes',
  labels: 'trace-bornes-libelles',
} as const;

export const REPLAY_LAYER = 'rejeu-marqueur';

/** Images du marqueur de rejeu : avec cap connu, et sans. */
export const REPLAY_ICONS = { heading: 'rejeu-cap', plain: 'rejeu' } as const;

/** Voir `layers.ts` : seule police embarquée par le style hors ligne. */
const FONT = ['Noto Sans Regular'];

const INK = '#ece7d2';
const BACKDROP = '#171a0e';

/**
 * La trace prend l'accent de l'interface, pas une couleur de statut.
 *
 * Une trace passée n'a pas d'état : elle ne dit ni « en ligne » ni « perdu »,
 * elle dit « voilà où il est passé ». La teindre en vert ou en ambre lui
 * ferait raconter la liaison d'un instant qui n'existe plus.
 */
const TRACE = '#9ccb5e';

export type TrackProperties = {
  /** `trace` pour la ligne, `depart` et `arrivee` pour les bornes. */
  readonly role: 'trace' | 'depart' | 'arrivee';
  readonly libelle: string;
};

export type TrackGeometry =
  | { readonly type: 'LineString'; readonly coordinates: [number, number][] }
  | { readonly type: 'Point'; readonly coordinates: [number, number] };

export type TrackFeature = {
  readonly type: 'Feature';
  readonly geometry: TrackGeometry;
  readonly properties: TrackProperties;
};

export type TrackFeatureCollection = {
  readonly type: 'FeatureCollection';
  readonly features: TrackFeature[];
};

export const NO_TRACK: TrackFeatureCollection = { type: 'FeatureCollection', features: [] };

/**
 * La trace en GeoJSON : une ligne, et ses deux bornes.
 *
 * Les bornes sont nommées « Départ » et « Arrivée » en toutes lettres. Sur une
 * trace qui se recoupe — une patrouille qui revient sur ses pas —, rien d'autre
 * ne dit dans quel sens elle a été parcourue, et c'est la première question
 * qu'on se pose en la regardant.
 *
 * Un point unique ne fait pas une ligne : la ligne est omise, la borne reste.
 * C'est le cas d'un véhicule qui n'a émis qu'une fois dans la fenêtre.
 */
export function trackToFeatures(points: readonly PositionPoint[]): TrackFeatureCollection {
  const coordinates = points.map(({ lon, lat }): [number, number] => [lon, lat]);
  const first = coordinates[0];
  const last = coordinates.at(-1);

  if (first === undefined || last === undefined) return NO_TRACK;

  const features: TrackFeature[] = [];

  if (coordinates.length > 1) {
    features.push({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates },
      properties: { role: 'trace', libelle: '' },
    });
  }

  features.push({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: first },
    properties: { role: 'depart', libelle: 'Départ' },
  });

  if (coordinates.length > 1) {
    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: last },
      properties: { role: 'arrivee', libelle: 'Arrivée' },
    });
  }

  return { type: 'FeatureCollection', features };
}

export type ReplayProperties = {
  readonly icone: string;
  readonly headingDeg: number;
};

export type ReplayFeatureCollection = {
  readonly type: 'FeatureCollection';
  readonly features: {
    readonly type: 'Feature';
    readonly geometry: { readonly type: 'Point'; readonly coordinates: [number, number] };
    readonly properties: ReplayProperties;
  }[];
};

export const NO_REPLAY: ReplayFeatureCollection = { type: 'FeatureCollection', features: [] };

/**
 * Le marqueur de rejeu à l'instant courant.
 *
 * Deux images comme pour la flotte : une flèche quand le cap est connu, un
 * disque quand il ne l'est pas. Un véhicule à l'arrêt cap inconnu et un
 * véhicule roulant plein nord ne doivent pas se dessiner pareil, même en rejeu.
 */
export function frameToFeature(frame: Frame | null): ReplayFeatureCollection {
  if (frame === null) return NO_REPLAY;

  const heading = frame.headingDeg;

  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [frame.lon, frame.lat] },
        properties: {
          icone: heading === null ? REPLAY_ICONS.plain : REPLAY_ICONS.heading,
          headingDeg: heading ?? 0,
        },
      },
    ],
  };
}

/**
 * Emprise de la trace.
 *
 * `boundsOf` vit dans `lib/geofences/geometry` : c'est de la géométrie, pas du
 * géorepérage, et en recopier une seconde version ici ferait deux fonctions à
 * corriger le jour où l'antiméridien cessera d'être hors sujet.
 */
export function trackBounds(points: readonly PositionPoint[]): Bounds | null {
  return boundsOf(points.map(({ lon, lat }): LngLat => [lon, lat]));
}

export function trackSourceSpec(): GeoJSONSourceSpecification {
  return { type: 'geojson', data: NO_TRACK };
}

export function replaySourceSpec(): GeoJSONSourceSpecification {
  return { type: 'geojson', data: NO_REPLAY };
}

/**
 * Couches de la trace, dans l'ordre d'empilement.
 *
 * La ligne d'abord, les bornes ensuite : un départ et une arrivée confondus —
 * une boucle — doivent rester lisibles par-dessus le tracé qui les relie.
 */
export function trackLayerSpecs(): readonly LayerSpecification[] {
  return [
    {
      id: TRACK_LAYERS.line,
      type: 'line',
      source: TRACK_SOURCE,
      filter: ['==', ['get', 'role'], 'trace'],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': TRACE,
        // Épaisse : c'est le sujet de l'écran, et une trace d'une heure sur un
        // fond de carte chargé disparaît sous deux pixels.
        'line-width': 3,
        'line-opacity': 0.9,
      },
    },
    {
      id: TRACK_LAYERS.bounds,
      type: 'circle',
      source: TRACK_SOURCE,
      filter: ['!=', ['get', 'role'], 'trace'],
      paint: {
        // Le départ est creux, l'arrivée pleine : la forme distingue les deux
        // bornes même en niveaux de gris, et les libellés font le reste.
        'circle-radius': 5,
        'circle-color': ['case', ['==', ['get', 'role'], 'arrivee'], INK, BACKDROP],
        'circle-stroke-width': 2,
        'circle-stroke-color': INK,
      },
    },
    {
      id: TRACK_LAYERS.labels,
      type: 'symbol',
      source: TRACK_SOURCE,
      filter: ['!=', ['get', 'role'], 'trace'],
      layout: {
        'text-field': ['get', 'libelle'],
        'text-font': FONT,
        'text-size': 11,
        'text-offset': [0, 1.1],
        'text-anchor': 'top',
        'text-allow-overlap': false,
      },
      paint: {
        'text-color': INK,
        'text-halo-color': BACKDROP,
        'text-halo-width': 1.2,
      },
    },
  ];
}

/**
 * Couche du marqueur de rejeu, posée **au-dessus** de la trace.
 *
 * Le marqueur est ce que l'opérateur suit des yeux ; le laisser passer sous la
 * ligne le ferait disparaître à chaque croisement de la trace avec elle-même.
 */
export function replayLayerSpec(): LayerSpecification {
  return {
    id: REPLAY_LAYER,
    type: 'symbol',
    source: REPLAY_SOURCE,
    layout: {
      'icon-image': ['get', 'icone'],
      'icon-rotate': ['get', 'headingDeg'],
      // Aligné sur la carte, comme en flotte : le cap est relevé par rapport au
      // nord vrai, pas au haut de la fenêtre.
      'icon-rotation-alignment': 'map',
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
    },
  };
}

/**
 * Enregistre les deux images du marqueur de rejeu.
 *
 * Mêmes formes que les marqueurs de flotte — `markerImage` est partagé — mais
 * dans la couleur de la trace : le marqueur de rejeu n'a pas de statut de
 * liaison à porter, il montre une position passée.
 */
export function registerReplayMarker(
  map: {
    hasImage: (id: string) => boolean;
    addImage: (id: string, image: ImageData, options?: { pixelRatio?: number }) => void;
  },
  ratio = 2,
): void {
  const images = [
    { id: REPLAY_ICONS.heading, heading: true },
    { id: REPLAY_ICONS.plain, heading: false },
  ];

  for (const image of images) {
    if (map.hasImage(image.id)) continue;
    map.addImage(image.id, markerImage(TRACE, image.heading, ratio), { pixelRatio: ratio });
  }
}
