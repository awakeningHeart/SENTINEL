import { VEHICLE_STATUSES } from '@sentinel/shared';
import type { VehicleStatus } from '@sentinel/shared';
import type {
  ExpressionSpecification,
  GeoJSONSourceSpecification,
  LayerSpecification,
} from 'maplibre-gl';

import { STATUS_COLORS, STATUS_PRIORITY } from './status';

/** Identifiant de la source de flotte, ajoutée par-dessus le fond de carte. */
export const FLEET_SOURCE = 'flotte';

export const FLEET_LAYERS = {
  clusters: 'flotte-amas',
  clusterCount: 'flotte-amas-nombre',
  /** Halo battant des véhicules dont la liaison est perdue. */
  pulse: 'flotte-halo-perdu',
  selection: 'flotte-selection',
  vehicles: 'flotte-vehicules',
} as const;

/**
 * Halo du véhicule silencieux — la seule animation continue de l'écran.
 *
 * « Un écran de veille ne doit pas bouger sans raison » : celle-ci en est une,
 * elle désigne un équipage dont on n'a plus de nouvelles, et c'est le seul
 * état qui appelle un regard immédiat. Le cycle dure 1,6 s comme au design.
 *
 * Rendu par une couche `circle` animée image par image plutôt que par le CSS :
 * les marqueurs sont dessinés dans le canvas de la carte, où aucune règle de
 * feuille de style n'entre. Les valeurs sont ici pour que la boucle
 * d'animation (`fleet-map.tsx`) n'ait aucun nombre en dur.
 */
export const PULSE = {
  periodMs: 1_600,
  /** Rayon en pixels, du plus serré au plus large. */
  minRadius: 7,
  maxRadius: 26,
} as const;

/** Rayon et opacité du halo à un instant donné du cycle. */
export function pulseAt(elapsedMs: number): { radius: number; opacity: number } {
  const phase = (elapsedMs % PULSE.periodMs) / PULSE.periodMs;

  return {
    radius: PULSE.minRadius + (PULSE.maxRadius - PULSE.minRadius) * phase,
    // L'opacité s'éteint plus vite que le rayon ne croît : c'est ce qui fait
    // lire une onde qui part du marqueur plutôt qu'un cercle qui grossit.
    opacity: Math.max(0, 1 - phase * phase),
  };
}

/**
 * Seule police disponible hors ligne (note de la phase 6).
 *
 * `Noto Sans Regular`, sans graisse. Un `text-font` réclamant « Noto Sans
 * Bold » afficherait des libellés vides, avec pour seul signe un 404 dans la
 * console — le genre de panne qui se découvre en démonstration.
 */
const FONT = ['Noto Sans Regular'];

const INK = '#ece7d2';
const BACKDROP = '#171a0e';

/**
 * Anneau de sélection : l'accent de l'interface, jamais une couleur de statut.
 *
 * Depuis la refonte SITAC, l'accent de l'interface **est** le vert clair du
 * design (`--sentinel-accent-hi`), plus clair que le vert d'état : c'est ce
 * qui le distingue à l'œil d'un marqueur « en ligne ». Et pas de rouge,
 * réservé aux alertes (PRD.md §5).
 */
const ACCENT = '#9ccb5e';

/**
 * Filtre ne désignant aucun véhicule.
 *
 * `vehicleId` est un UUID : la chaîne vide n'en est pas un, et n'en sera
 * jamais un. Éteindre la couche en la retirant puis en la rajoutant coûterait
 * un recalcul de style complet à chaque changement de sélection.
 */
export const NO_SELECTION: ExpressionSpecification = ['==', ['get', 'vehicleId'], ''];

/** Filtre isolant le véhicule sélectionné, ou aucun. */
export function selectionFilter(vehicleId: string | null): ExpressionSpecification {
  return vehicleId === null ? NO_SELECTION : ['==', ['get', 'vehicleId'], vehicleId];
}

/** Nom de l'accumulateur d'amas comptant les véhicules d'un statut. */
function counterOf(status: VehicleStatus): string {
  return `n_${status.toLowerCase()}`;
}

/**
 * Compteurs par statut, agrégés par MapLibre au fil du regroupement.
 *
 * Sans eux, un amas ne connaîtrait que son effectif. Or c'est la **composition**
 * qui décide de sa couleur : douze véhicules dont un a perdu la liaison doivent
 * s'afficher en rouge, sinon le seul qui appelle une réaction disparaît
 * derrière les onze autres au moment précis où il faut le voir.
 */
function clusterProperties(): Record<string, unknown> {
  return Object.fromEntries(
    VEHICLE_STATUSES.map((status) => [
      counterOf(status),
      ['+', ['case', ['==', ['get', 'status'], status], 1, 0]],
    ]),
  );
}

/**
 * Couleur d'un amas : celle du pire statut qu'il contient.
 *
 * Construite à partir de `STATUS_PRIORITY` plutôt qu'écrite à la main, pour
 * que l'ordre n'existe qu'à un seul endroit. Le dernier de la liste sert de
 * repli et ne porte pas de test : à ce stade, il ne reste que lui.
 */
function clusterColor(): ExpressionSpecification {
  const tested = STATUS_PRIORITY.slice(0, -1);
  const fallback = STATUS_PRIORITY[STATUS_PRIORITY.length - 1] ?? 'PANNE';

  const branches = tested.flatMap((status) => [
    ['>', ['get', counterOf(status)], 0],
    STATUS_COLORS[status],
  ]);

  return ['case', ...branches, STATUS_COLORS[fallback]] as unknown as ExpressionSpecification;
}

/**
 * Source de la flotte.
 *
 * `clusterMaxZoom: 13` : au-delà, chaque véhicule est rendu seul. Le
 * regroupement sert la lisibilité d'une vue d'ensemble, pas celle d'un
 * carrefour — un opérateur qui a zoomé veut voir les véhicules, pas un chiffre.
 *
 * `maxzoom: 16` sur la source, au-dessus du `clusterMaxZoom`, sans quoi
 * MapLibre cesse de recalculer les grappes à l'approche et laisse des amas
 * figés à fort zoom.
 */
export function fleetSourceSpec(): GeoJSONSourceSpecification {
  return {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: [] },
    cluster: true,
    clusterRadius: 44,
    clusterMaxZoom: 13,
    maxzoom: 16,
    clusterProperties: clusterProperties(),
  };
}

/**
 * Couches de la flotte, dans l'ordre d'empilement.
 *
 * Les véhicules passent **au-dessus** des amas : à la frontière d'un
 * regroupement, un marqueur isolé ne doit pas se retrouver caché sous un
 * disque.
 */
export function fleetLayerSpecs(): readonly LayerSpecification[] {
  return [
    {
      id: FLEET_LAYERS.clusters,
      type: 'circle',
      source: FLEET_SOURCE,
      filter: ['has', 'point_count'],
      paint: {
        'circle-color': clusterColor(),
        'circle-opacity': 0.85,
        // Le rayon suit l'effectif par paliers : une échelle continue rendrait
        // deux amas de 4 et 6 véhicules indiscernables.
        'circle-radius': ['step', ['get', 'point_count'], 14, 10, 18, 30, 24],
        'circle-stroke-width': 1.5,
        'circle-stroke-color': BACKDROP,
      },
    },
    {
      id: FLEET_LAYERS.clusterCount,
      type: 'symbol',
      source: FLEET_SOURCE,
      filter: ['has', 'point_count'],
      layout: {
        'text-field': ['get', 'point_count_abbreviated'],
        'text-font': FONT,
        'text-size': 12,
        'text-allow-overlap': true,
      },
      paint: {
        // Le chiffre est posé sur un disque déjà coloré : il lui faut un
        // fond sombre, pas la couleur du statut.
        'text-color': BACKDROP,
        'text-halo-color': BACKDROP,
        'text-halo-width': 0.4,
      },
    },
    {
      /*
       * Halo des véhicules perdus, sous tout le reste : c'est une onde qui
       * part du marqueur, elle ne doit ni le masquer ni masquer son voisin.
       * Le filtre écarte les amas — un halo par véhicule, pas par grappe.
       */
      id: FLEET_LAYERS.pulse,
      type: 'circle',
      source: FLEET_SOURCE,
      filter: ['all', ['!', ['has', 'point_count']], ['==', ['get', 'status'], 'PERDU']],
      paint: {
        'circle-radius': PULSE.minRadius,
        'circle-opacity': 0,
        'circle-stroke-width': 2,
        'circle-stroke-color': STATUS_COLORS.PERDU,
        'circle-stroke-opacity': 0,
      },
    },
    {
      /*
       * Anneau de sélection, glissé **entre** les amas et les véhicules : sous
       * le marqueur, qu'il ne doit pas masquer, et au-dessus des amas, faute
       * de quoi un véhicule sélectionné à la frontière d'un regroupement
       * verrait son anneau disparaître sous un disque.
       */
      id: FLEET_LAYERS.selection,
      type: 'circle',
      source: FLEET_SOURCE,
      filter: NO_SELECTION,
      paint: {
        'circle-radius': 15,
        // Disque transparent : seul l'anneau se voit, le marqueur reste lisible.
        'circle-opacity': 0,
        'circle-stroke-width': 2,
        'circle-stroke-color': ACCENT,
      },
    },
    {
      id: FLEET_LAYERS.vehicles,
      type: 'symbol',
      source: FLEET_SOURCE,
      filter: ['!', ['has', 'point_count']],
      layout: {
        'icon-image': ['get', 'icone'],
        'icon-rotate': ['get', 'headingDeg'],
        /*
         * `map` et non `viewport` : le cap est relevé par rapport au nord
         * vrai. Aligné sur l'écran, un marqueur continuerait de pointer vers
         * le haut de la fenêtre quelle que soit l'orientation de la carte, et
         * afficherait un cap faux dès que l'opérateur fait pivoter la vue.
         */
        'icon-rotation-alignment': 'map',
        // Un marqueur n'est jamais écarté : deux cents véhicules serrés sur un
        // dépôt doivent tous rester visibles, quitte à se chevaucher.
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
        'text-field': ['get', 'libelle'],
        'text-font': FONT,
        'text-size': 11,
        'text-offset': [0, 1.3],
        'text-anchor': 'top',
        'text-line-height': 1.1,
        // Le libellé, lui, peut disparaître quand ça se bouscule — mais son
        // icône reste. C'est ce que dit `text-optional`.
        'text-optional': true,
      },
      paint: {
        'text-color': INK,
        'text-halo-color': BACKDROP,
        'text-halo-width': 1.2,
      },
    },
  ];
}
