import { GEOFENCE_KINDS } from '@sentinel/shared';
import type { GeofenceKind, GeofenceView } from '@sentinel/shared';

import { boundsOf, circleRing, distanceM, midpoint } from '../geofences/geometry';
import type { Bounds, LngLat } from '../geofences/geometry';
import { MIN_VERTICES, closedRing, verticesOf } from '../geofences/sketch';
import type { Sketch } from '../geofences/sketch';

/**
 * Palette des zones (PRD.md §2 F5, §5).
 *
 * Trois des quatre couleurs sont celles des statuts de véhicule, et c'est
 * délibéré : le code couleur de l'interface est unique — vert nominal, ambre
 * attention, rouge interdiction — et lui faire dire deux choses selon l'objet
 * regardé demanderait deux légendes. La confusion est évitée par la forme, pas
 * par la teinte : une zone est une **surface** translucide bordée d'un trait,
 * un véhicule est un marqueur ponctuel.
 *
 * Le rouge d'`INTERDITE` ne contredit pas « le rouge est réservé aux alertes,
 * jamais décoratif » : une zone interdite est précisément la frontière dont le
 * franchissement lève une alerte (`ENTREE_ZONE_INTERDITE`). Il n'y a pas de
 * lecture plus juste que celle-là.
 *
 * `POINT_DE_CONTROLE` prend le bleu des repères fixes (`--sentinel-info`), qui
 * ne dit ni « bien » ni
 * « attention » — ce qui est exactement son cas : un point de passage n'est pas
 * un niveau de gravité. La sélection, elle, ne se signale donc pas par une
 * couleur mais par un **halo clair**, sans quoi les deux se confondraient.
 */
export const ZONE_COLORS: Record<GeofenceKind, string> = {
  AUTORISEE: '#8fbe55',
  INTERDITE: '#d9534a',
  SURVEILLANCE: '#e0a83c',
  POINT_DE_CONTROLE: '#5a8fc7',
};

/** Propriétés portées par une zone. Scalaires : les expressions MapLibre ne lisent rien d'autre. */
export type ZoneProperties = {
  readonly geofenceId: string;
  readonly name: string;
  readonly kind: GeofenceKind;
  readonly actif: boolean;
  /** Texte affiché au centre de la zone. */
  readonly libelle: string;
};

export type PolygonCoordinates = [number, number][][];

export type ZoneFeature = {
  readonly type: 'Feature';
  readonly id: number;
  readonly geometry: { readonly type: 'Polygon'; readonly coordinates: PolygonCoordinates };
  readonly properties: ZoneProperties;
};

export type ZoneFeatureCollection = {
  readonly type: 'FeatureCollection';
  readonly features: ZoneFeature[];
};

/** Collection vide, partagée : une constante de module ne fait pas recharger la source. */
export const NO_ZONES: ZoneFeatureCollection = { type: 'FeatureCollection', features: [] };

/**
 * Libellé posé au centre d'une zone.
 *
 * L'état inactif est écrit, pas seulement dessiné en pointillés : PRD.md §5
 * refuse qu'une information ne tienne qu'à un signe graphique, et « pourquoi
 * cette zone ne déclenche-t-elle rien » est exactement la question qu'un
 * opérateur se pose devant un contour qu'il croit actif.
 */
function labelOf(zone: GeofenceView): string {
  return zone.isActive ? zone.name : `${zone.name} (inactive)`;
}

/**
 * Zones en couche de polygones.
 *
 * Les zones **inactives** sont incluses. Les écarter les rendrait
 * inatteignables au moment précis où il faut les réactiver, et l'interface ne
 * proposerait plus qu'un aller simple vers la suppression.
 */
export function zonesToFeatures(zones: readonly GeofenceView[]): ZoneFeatureCollection {
  return {
    type: 'FeatureCollection',
    features: zones.map((zone, index) => ({
      type: 'Feature',
      // Index d'instantané, comme pour la flotte : il suffit à MapLibre, et
      // `geofenceId` reste dans les propriétés pour tout ce qui doit durer.
      id: index,
      geometry: { type: 'Polygon', coordinates: zone.shape.coordinates },
      properties: {
        geofenceId: zone.id,
        name: zone.name,
        kind: zone.kind,
        actif: zone.isActive,
        libelle: labelOf(zone),
      },
    })),
  };
}

/** Emprise d'une zone, calculée sur son enveloppe : les trous sont dedans par définition. */
export function zoneBounds(zone: GeofenceView): Bounds | null {
  const envelope = zone.shape.coordinates[0] ?? [];

  return boundsOf(envelope.map(([lon, lat]): LngLat => [lon, lat]));
}

/** Rôle d'un trait du croquis. Ce qui se déplace se distingue de ce qui se regarde. */
export type SketchRole = 'trace' | 'sommet' | 'milieu';

export type SketchProperties = {
  readonly role: SketchRole;
  /**
   * Rang du sommet, ou du côté pour une poignée de milieu.
   *
   * C'est par lui que la carte désigne au réducteur ce qui a été saisi : sans
   * rang, un sommet lâché ne serait qu'un point de plus sur la carte.
   */
  readonly index: number;
};

export type SketchGeometry =
  | { readonly type: 'Polygon'; readonly coordinates: PolygonCoordinates }
  | { readonly type: 'LineString'; readonly coordinates: [number, number][] }
  | { readonly type: 'Point'; readonly coordinates: [number, number] };

export type SketchFeature = {
  readonly type: 'Feature';
  readonly geometry: SketchGeometry;
  readonly properties: SketchProperties;
};

export type SketchFeatureCollection = {
  readonly type: 'FeatureCollection';
  readonly features: SketchFeature[];
};

export const NO_SKETCH: SketchFeatureCollection = { type: 'FeatureCollection', features: [] };

const vertexFeature = (point: LngLat, index: number, role: SketchRole): SketchFeature => ({
  type: 'Feature',
  geometry: { type: 'Point', coordinates: [point[0], point[1]] },
  properties: { role, index },
});

/**
 * Le tracé en cours, en GeoJSON.
 *
 * `cursor` est la position courante du pointeur, que la carte tient elle-même :
 * elle n'entre jamais dans le magasin. Un état React réécrit soixante fois par
 * seconde ferait retracer tout le panneau à chaque mouvement de souris, pour
 * une information qui ne concerne que la carte.
 *
 * Ce que le curseur ajoute :
 *
 * - **polygone** — le sommet qu'on est en train de placer, de sorte que la
 *   surface se referme devant l'opérateur au lieu de sauter à chaque clic ;
 * - **cercle** — le rayon tant qu'il n'est pas fixé, c'est-à-dire le geste
 *   entier ; sans lui, le second clic serait une devinette.
 *
 * Les **sommets** rendus sont les vrais, jamais le curseur : ce sont eux qu'on
 * saisit, et une poignée sous le pointeur se saisirait elle-même.
 */
export function sketchToFeatures(
  sketch: Sketch | null,
  cursor: LngLat | null,
): SketchFeatureCollection {
  if (sketch === null) return NO_SKETCH;

  const features: SketchFeature[] = [];

  if (sketch.tool === 'cercle') {
    const { center } = sketch;
    if (center === null) return NO_SKETCH;

    const radius = sketch.radiusM ?? (cursor === null ? 0 : distanceM(center, cursor));

    if (radius > 0) {
      features.push({
        type: 'Feature',
        geometry: { type: 'Polygon', coordinates: [closedRing(circleRing(center, radius))] },
        properties: { role: 'trace', index: 0 },
      });
    }

    features.push(vertexFeature(center, 0, 'sommet'));

    return { type: 'FeatureCollection', features };
  }

  const { vertices } = sketch;
  // Le curseur ne prolonge que la création : sur une enveloppe reprise, le
  // tracé est complet et un sommet flottant n'aurait aucun sens.
  const drawn =
    sketch.tool === 'polygone' && cursor !== null ? [...vertices, cursor] : [...vertices];

  if (drawn.length >= MIN_VERTICES) {
    const holes = sketch.tool === 'edition' ? sketch.holes : [];

    features.push({
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [
          closedRing(drawn),
          ...holes.map((hole) => hole.map(([lon, lat]): [number, number] => [lon, lat])),
        ],
      },
      properties: { role: 'trace', index: 0 },
    });
  } else if (drawn.length === 2) {
    // Deux points n'enferment rien : sans ce segment, le premier côté d'un
    // polygone serait invisible jusqu'au troisième clic.
    features.push({
      type: 'Feature',
      geometry: {
        type: 'LineString',
        coordinates: drawn.map(([lon, lat]): [number, number] => [lon, lat]),
      },
      properties: { role: 'trace', index: 0 },
    });
  }

  vertices.forEach((vertex, index) => features.push(vertexFeature(vertex, index, 'sommet')));

  /*
   * Poignées de milieu : en édition seulement.
   *
   * Elles servent à **densifier** un tracé existant, ce qui est un geste de
   * correction. Pendant la création, les sommets s'ajoutent au bout par un
   * simple clic sur la carte : y superposer une poignée entre chaque paire
   * couvrirait le tracé de points qui ne veulent pas dire la même chose.
   */
  if (sketch.tool === 'edition' && vertices.length >= MIN_VERTICES) {
    vertices.forEach((vertex, index) => {
      const next = vertices[(index + 1) % vertices.length];
      if (next === undefined) return;

      features.push(vertexFeature(midpoint(vertex, next), index, 'milieu'));
    });
  }

  return { type: 'FeatureCollection', features };
}

/** Emprise du tracé en cours, pour savoir où il se trouve. */
export function sketchBounds(sketch: Sketch): Bounds | null {
  if (sketch.tool === 'cercle') {
    if (sketch.center === null) return null;
    const radius = sketch.radiusM ?? 0;

    return radius <= 0 ? boundsOf([sketch.center]) : boundsOf(circleRing(sketch.center, radius));
  }

  return boundsOf(verticesOf(sketch));
}

/** Toutes les couleurs de zone, dans l'ordre des types. Sert à la légende. */
export function zoneKindColors(): readonly { kind: GeofenceKind; color: string }[] {
  return GEOFENCE_KINDS.map((kind) => ({ kind, color: ZONE_COLORS[kind] }));
}
