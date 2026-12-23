import type { AnnotationKind, AnnotationView } from '@sentinel/shared';
import type {
  ExpressionSpecification,
  GeoJSONSourceSpecification,
  LayerSpecification,
} from 'maplibre-gl';

import type { LngLat } from '../geofences/geometry';
import { closedRing } from '../geofences/sketch';
import type { AnnotationSketch } from '../annotations/sketch';
import type { SketchFeature, SketchFeatureCollection } from './zones';

/** Source des annotations, ajoutée par-dessus les zones et sous la flotte. */
export const ANNOTATION_SOURCE = 'annotations';

export const ANNOTATION_LAYERS = {
  fill: 'annotations-surface',
  line: 'annotations-trait',
  halo: 'annotations-halo',
  points: 'annotations-points',
  labels: 'annotations-libelles',
} as const;

const FONT = ['Noto Sans Regular'];

const INK = '#ece7d2';
const BACKDROP = '#171a0e';
const ACCENT = '#9ccb5e';

/**
 * Les annotations sont **en encre**, pas en couleur.
 *
 * Toutes les teintes de la carte disent déjà quelque chose : vert, ambre et
 * rouge portent l'état d'un véhicule et le type d'une zone, le bleu d'accent
 * porte la sélection et la trace d'historique. Une annotation, elle, n'est ni un
 * état ni une règle — c'est **la main d'un opérateur** posée sur la carte. Lui
 * donner une couleur sémantique reviendrait à lui faire dire ce qu'elle ne dit
 * pas ; l'encre la distingue de tout le reste sans rien affirmer.
 */
const MARK = INK;

export type AnnotationProperties = {
  readonly annotationId: string;
  readonly kind: AnnotationKind;
  readonly libelle: string;
};

export type AnnotationGeometryDocument =
  | { readonly type: 'Point'; readonly coordinates: [number, number] }
  | { readonly type: 'LineString'; readonly coordinates: [number, number][] }
  | { readonly type: 'Polygon'; readonly coordinates: [number, number][][] };

export type AnnotationFeature = {
  readonly type: 'Feature';
  readonly geometry: AnnotationGeometryDocument;
  readonly properties: AnnotationProperties;
};

export type AnnotationFeatureCollection = {
  readonly type: 'FeatureCollection';
  readonly features: AnnotationFeature[];
};

export const NO_ANNOTATIONS: AnnotationFeatureCollection = {
  type: 'FeatureCollection',
  features: [],
};

/**
 * Les annotations en GeoJSON.
 *
 * Le libellé voyage dans les propriétés : c'est lui qui fait d'un trait une
 * annotation. Une ligne sans texte ne serait qu'un trait de plus sur une carte
 * qui en porte déjà beaucoup — PRD.md §2 F6 demande d'ailleurs « zone libre
 * **+ libellé** ».
 */
export function annotationsToFeatures(
  annotations: readonly AnnotationView[],
): AnnotationFeatureCollection {
  return {
    type: 'FeatureCollection',
    features: annotations.map((annotation) => ({
      type: 'Feature',
      geometry: annotation.geometry,
      properties: {
        annotationId: annotation.id,
        kind: annotation.kind,
        libelle: annotation.label,
      },
    })),
  };
}

/** Filtre ne désignant aucune annotation : un UUID n'est jamais la chaîne vide. */
export const NO_ANNOTATION_SELECTION: ExpressionSpecification = ['==', ['get', 'annotationId'], ''];

export function annotationSelectionFilter(id: string | null): ExpressionSpecification {
  return id === null ? NO_ANNOTATION_SELECTION : ['==', ['get', 'annotationId'], id];
}

export function annotationSourceSpec(): GeoJSONSourceSpecification {
  return { type: 'geojson', data: NO_ANNOTATIONS };
}

/**
 * Couches des annotations, dans l'ordre d'empilement.
 *
 * Elles sont posées **au-dessus des zones et sous la flotte** : une annotation
 * commente la situation, elle ne doit ni disparaître sous une zone translucide,
 * ni masquer un véhicule — c'est lui qu'on suit.
 */
export function annotationLayerSpecs(): readonly LayerSpecification[] {
  return [
    {
      id: ANNOTATION_LAYERS.fill,
      type: 'fill',
      source: ANNOTATION_SOURCE,
      filter: ['==', ['geometry-type'], 'Polygon'],
      // Très discret : une surface annotée délimite, elle ne colore pas la
      // carte. Le contour et le libellé font le travail.
      paint: { 'fill-color': MARK, 'fill-opacity': 0.08 },
    },
    {
      id: ANNOTATION_LAYERS.halo,
      type: 'line',
      source: ANNOTATION_SOURCE,
      filter: annotationSelectionFilter(null),
      paint: { 'line-color': ACCENT, 'line-width': 5, 'line-opacity': 0.7, 'line-blur': 1 },
    },
    {
      id: ANNOTATION_LAYERS.line,
      type: 'line',
      source: ANNOTATION_SOURCE,
      filter: ['!=', ['geometry-type'], 'Point'],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': MARK,
        'line-width': 2,
        // Pointillé court : une annotation se distingue d'une zone au premier
        // coup d'œil, y compris en niveaux de gris.
        'line-dasharray': [3, 1.5],
      },
    },
    {
      id: ANNOTATION_LAYERS.points,
      type: 'circle',
      source: ANNOTATION_SOURCE,
      filter: ['==', ['geometry-type'], 'Point'],
      paint: {
        'circle-radius': 5,
        'circle-color': BACKDROP,
        'circle-stroke-width': 2,
        'circle-stroke-color': MARK,
      },
    },
    {
      id: ANNOTATION_LAYERS.labels,
      type: 'symbol',
      source: ANNOTATION_SOURCE,
      layout: {
        'text-field': ['get', 'libelle'],
        'text-font': FONT,
        'text-size': 11,
        'text-offset': [0, 1],
        'text-anchor': 'top',
        'text-max-width': 12,
        // Un libellé peut s'effacer quand ça se bouscule ; le trait, lui, reste.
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
 * Le croquis d'annotation, dans la **même forme** que celui des zones.
 *
 * La carte ne connaît qu'un seul croquis à la fois et une seule paire de couches
 * pour l'afficher : elle n'a pas à savoir si ce qu'on trace deviendra une zone
 * ou une annotation. C'est la page qui le sait, et qui lui passe de quoi
 * dessiner.
 */
export function annotationSketchToFeatures(
  sketch: AnnotationSketch | null,
  cursor: LngLat | null,
): SketchFeatureCollection {
  if (sketch === null) return { type: 'FeatureCollection', features: [] };

  const features: SketchFeature[] = [];

  // Le curseur prolonge le tracé d'une ligne ou d'un contour : sans lui, le
  // segment en cours serait invisible jusqu'au clic suivant. Un marqueur, lui,
  // n'a rien à prolonger.
  const drawn =
    sketch.kind !== 'MARKER' && cursor !== null ? [...sketch.points, cursor] : [...sketch.points];

  if (sketch.kind === 'AREA' && drawn.length >= 3) {
    features.push({
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: [closedRing(drawn)] },
      properties: { role: 'trace', index: 0 },
    });
  } else if (drawn.length >= 2) {
    features.push({
      type: 'Feature',
      geometry: {
        type: 'LineString',
        coordinates: drawn.map(([lon, lat]): [number, number] => [lon, lat]),
      },
      properties: { role: 'trace', index: 0 },
    });
  }

  sketch.points.forEach((point, index) => {
    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [point[0], point[1]] },
      properties: { role: 'sommet', index },
    });
  });

  return { type: 'FeatureCollection', features };
}
