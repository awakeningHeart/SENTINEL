import { GEOFENCE_KINDS } from '@sentinel/shared';
import type {
  ExpressionSpecification,
  GeoJSONSourceSpecification,
  LayerSpecification,
} from 'maplibre-gl';

import { ZONE_COLORS } from './zones';

/** Sources ajoutées par-dessus le fond de carte, sous la flotte. */
export const ZONE_SOURCE = 'zones';
export const SKETCH_SOURCE = 'zones-croquis';

export const ZONE_LAYERS = {
  fill: 'zones-surface',
  halo: 'zones-halo',
  outline: 'zones-contour',
  dashed: 'zones-contour-inactif',
  label: 'zones-nom',
} as const;

export const SKETCH_LAYERS = {
  fill: 'croquis-surface',
  line: 'croquis-contour',
  midpoints: 'croquis-milieux',
  vertices: 'croquis-sommets',
} as const;

/** Voir `layers.ts` : seule police embarquée par le style hors ligne. */
const FONT = ['Noto Sans Regular'];

const INK = '#ece7d2';
const BACKDROP = '#171a0e';
const ACCENT = '#9ccb5e';

/** Filtre ne désignant aucune zone : un UUID n'est jamais la chaîne vide. */
export const NO_ZONE_SELECTION: ExpressionSpecification = ['==', ['get', 'geofenceId'], ''];

export function zoneSelectionFilter(geofenceId: string | null): ExpressionSpecification {
  return geofenceId === null ? NO_ZONE_SELECTION : ['==', ['get', 'geofenceId'], geofenceId];
}

/**
 * Couleur d'une zone, selon son type.
 *
 * Construite depuis `GEOFENCE_KINDS` plutôt qu'écrite à la main : un type
 * ajouté au domaine se retrouve ici sans qu'on y pense, au lieu d'être dessiné
 * dans la couleur de repli sans que rien ne le signale.
 */
function kindColor(): ExpressionSpecification {
  const branches = GEOFENCE_KINDS.flatMap((kind) => [kind, ZONE_COLORS[kind]]);

  return ['match', ['get', 'kind'], ...branches, INK] as unknown as ExpressionSpecification;
}

export function zoneSourceSpec(): GeoJSONSourceSpecification {
  // Aucun regroupement : des surfaces ne s'agrègent pas, et une zone qui
  // disparaîtrait au dézoom cesserait d'expliquer les alertes qu'elle produit.
  return { type: 'geojson', data: { type: 'FeatureCollection', features: [] } };
}

export function sketchSourceSpec(): GeoJSONSourceSpecification {
  return { type: 'geojson', data: { type: 'FeatureCollection', features: [] } };
}

/**
 * Couches des zones, dans l'ordre d'empilement.
 *
 * Elles sont posées **avant** celles de la flotte : un marqueur ne doit jamais
 * passer sous une surface, fût-elle translucide — c'est lui qu'on suit.
 *
 * Le contour est scindé en deux couches, pleine et pointillée.
 * `line-dasharray` n'accepte pas d'expression pilotée par les données dans
 * MapLibre : une seule couche ne pourrait donc pas distinguer une zone inactive
 * autrement que par sa couleur, ce que PRD.md §5 refuse.
 */
export function zoneLayerSpecs(): readonly LayerSpecification[] {
  return [
    {
      id: ZONE_LAYERS.fill,
      type: 'fill',
      source: ZONE_SOURCE,
      paint: {
        'fill-color': kindColor(),
        // Assez pour teinter, pas assez pour cacher la carte dessous : un fond
        // de carte illisible sous une zone de dix kilomètres ne sert personne.
        // Une zone inactive s'efface encore : elle ne décide de rien.
        'fill-opacity': ['case', ['==', ['get', 'actif'], true], 0.14, 0.05],
      },
    },
    {
      /*
       * Halo de sélection, glissé **sous** le contour et non par-dessus : la
       * couleur du type doit rester lisible sur la zone désignée. Clair et non
       * coloré — les quatre teintes sont prises par les types, et une
       * cinquième se lirait comme un cinquième type.
       */
      id: ZONE_LAYERS.halo,
      type: 'line',
      source: ZONE_SOURCE,
      filter: NO_ZONE_SELECTION,
      paint: {
        'line-color': INK,
        'line-width': 5,
        'line-opacity': 0.75,
        'line-blur': 1,
      },
    },
    {
      id: ZONE_LAYERS.outline,
      type: 'line',
      source: ZONE_SOURCE,
      filter: ['==', ['get', 'actif'], true],
      paint: { 'line-color': kindColor(), 'line-width': 1.6 },
    },
    {
      id: ZONE_LAYERS.dashed,
      type: 'line',
      source: ZONE_SOURCE,
      filter: ['==', ['get', 'actif'], false],
      paint: {
        'line-color': kindColor(),
        'line-width': 1.4,
        'line-opacity': 0.7,
        'line-dasharray': [2, 2],
      },
    },
    {
      id: ZONE_LAYERS.label,
      type: 'symbol',
      source: ZONE_SOURCE,
      layout: {
        'text-field': ['get', 'libelle'],
        'text-font': FONT,
        'text-size': 11,
        // Un nom de zone peut disparaître quand ça se bouscule : le contour
        // reste, et c'est lui qui porte l'information de position.
        'text-allow-overlap': false,
        'text-max-width': 10,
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
 * Couches du tracé en cours, posées **au-dessus de tout**.
 *
 * Ce qu'on est en train de dessiner prime sur ce qui existe déjà : un sommet
 * caché sous un marqueur de véhicule serait insaisissable.
 */
export function sketchLayerSpecs(): readonly LayerSpecification[] {
  return [
    {
      id: SKETCH_LAYERS.fill,
      type: 'fill',
      source: SKETCH_SOURCE,
      filter: ['==', ['get', 'role'], 'trace'],
      paint: { 'fill-color': ACCENT, 'fill-opacity': 0.16 },
    },
    {
      id: SKETCH_LAYERS.line,
      type: 'line',
      source: SKETCH_SOURCE,
      filter: ['==', ['get', 'role'], 'trace'],
      paint: { 'line-color': ACCENT, 'line-width': 2 },
    },
    {
      /*
       * Poignées de milieu : creuses et plus petites que les sommets. Elles
       * n'existent pas encore en tant que sommets — les dessiner pareil
       * laisserait croire à un tracé deux fois plus dense qu'il n'est.
       */
      id: SKETCH_LAYERS.midpoints,
      type: 'circle',
      source: SKETCH_SOURCE,
      filter: ['==', ['get', 'role'], 'milieu'],
      paint: {
        'circle-radius': 3.5,
        'circle-color': BACKDROP,
        'circle-opacity': 0.9,
        'circle-stroke-width': 1.5,
        'circle-stroke-color': ACCENT,
      },
    },
    {
      id: SKETCH_LAYERS.vertices,
      type: 'circle',
      source: SKETCH_SOURCE,
      filter: ['==', ['get', 'role'], 'sommet'],
      paint: {
        // Assez large pour être visé à la souris sans zoomer : c'est la seule
        // cible du dessin, et la manquer déplace la carte au lieu du sommet.
        'circle-radius': 5.5,
        'circle-color': INK,
        'circle-stroke-width': 2,
        'circle-stroke-color': ACCENT,
      },
    },
  ];
}
