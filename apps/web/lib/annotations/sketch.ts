// Le tracé d'une annotation en cours de dessin (TASKS.md 7.12).
//
// Même parti pris qu'au dessin de zones : un réducteur pur, la carte n'émet que
// des gestes géographiques, et rien ici ne connaît MapLibre. Ce module est
// pourtant plus simple que son cousin — une annotation ne décide de rien, il n'y
// a donc ni cercle à convertir, ni trou à préserver, ni surface à refuser.
//
// **Une seule forme de travail pour les trois genres** : une liste de points.
// Ce qui les distingue tient en deux règles — combien de points il en faut, et
// ce qu'on en fait à la fin. Trois structures séparées auraient triplé les
// gestes (poser, déplacer, défaire) pour la même arithmétique.

import { ANNOTATION_KINDS, GEOFENCE_MAX_VERTICES } from '@sentinel/shared';
import type { AnnotationGeometry, AnnotationKind } from '@sentinel/shared';

import { ringSelfIntersects } from '../geofences/geometry';
import type { LngLat } from '../geofences/geometry';
import { closedRing } from '../geofences/sketch';

export type AnnotationSketch = {
  readonly kind: AnnotationKind;
  readonly points: readonly LngLat[];
};

/**
 * Nombre de points qu'il faut à chaque genre.
 *
 * Un marqueur en veut un ; une ligne en relie au moins deux ; une surface en
 * enferme au moins trois — le quatrième point de la RFC 7946 est la répétition
 * du premier, ajoutée à la fermeture.
 */
export const MIN_POINTS: Record<AnnotationKind, number> = {
  MARKER: 1,
  LINE: 2,
  AREA: 3,
};

export function startSketch(kind: AnnotationKind): AnnotationSketch {
  return { kind, points: [] };
}

const samePoint = (a: LngLat, b: LngLat): boolean => a[0] === b[0] && a[1] === b[1];

/**
 * Un point cliqué sur la carte.
 *
 * Le marqueur **se déplace** au lieu de s'accumuler : cliquer une seconde fois
 * corrige le premier clic, ce qui est le geste qu'on attend d'un point unique.
 * Une ligne et une surface s'allongent, en ignorant le clic tombé exactement sur
 * le point précédent — ce que produit un double-clic, et qui donnerait un
 * segment de longueur nulle.
 */
export function addPoint(sketch: AnnotationSketch, point: LngLat): AnnotationSketch {
  if (sketch.kind === 'MARKER') return { ...sketch, points: [point] };

  const last = sketch.points.at(-1);
  if (last !== undefined && samePoint(last, point)) return sketch;
  if (sketch.points.length >= GEOFENCE_MAX_VERTICES) return sketch;

  return { ...sketch, points: [...sketch.points, point] };
}

/** Défait le dernier point posé. */
export function undo(sketch: AnnotationSketch): AnnotationSketch {
  return { ...sketch, points: sketch.points.slice(0, -1) };
}

/** Déplace un point. Un rang hors bornes laisse le tracé intact. */
export function movePoint(
  sketch: AnnotationSketch,
  index: number,
  point: LngLat,
): AnnotationSketch {
  if (index < 0 || index >= sketch.points.length) return sketch;

  return { ...sketch, points: sketch.points.map((held, i) => (i === index ? point : held)) };
}

/**
 * Supprime un point, jamais en dessous du minimum du genre.
 *
 * Refuser plutôt que d'accepter et de rendre un tracé invalide : l'opérateur
 * voit son point rester en place, ce qui se comprend, au lieu de voir le bouton
 * d'enregistrement s'éteindre sans explication.
 */
export function removePoint(sketch: AnnotationSketch, index: number): AnnotationSketch {
  if (index < 0 || index >= sketch.points.length) return sketch;
  if (sketch.points.length <= MIN_POINTS[sketch.kind]) return sketch;

  return { ...sketch, points: sketch.points.filter((_, i) => i !== index) };
}

/**
 * La géométrie à envoyer, ou `null` si le tracé n'est pas complet.
 *
 * La fermeture d'une surface est faite **ici et une seule fois** : le tracé de
 * travail reste ouvert, pour que déplacer ou supprimer un point n'ait jamais à
 * réserver un cas particulier au sommet dédoublé.
 */
export function geometryOf(sketch: AnnotationSketch): AnnotationGeometry | null {
  if (sketch.points.length < MIN_POINTS[sketch.kind]) return null;

  const first = sketch.points[0];

  if (sketch.kind === 'MARKER') {
    return first === undefined ? null : { type: 'Point', coordinates: [first[0], first[1]] };
  }

  if (sketch.kind === 'LINE') {
    return {
      type: 'LineString',
      coordinates: sketch.points.map(([lon, lat]): [number, number] => [lon, lat]),
    };
  }

  return { type: 'Polygon', coordinates: [closedRing(sketch.points)] };
}

/**
 * Ce qui empêche d'enregistrer, en une phrase — `null` si rien.
 *
 * Une phrase et non un booléen, pour la même raison qu'au dessin de zones : un
 * bouton grisé sans motif fait recommencer, un motif fait corriger.
 */
export function sketchIssue(sketch: AnnotationSketch): string | null {
  const needed = MIN_POINTS[sketch.kind];

  if (sketch.points.length < needed) {
    return needed === 1
      ? 'Cliquez sur la carte pour poser le marqueur.'
      : `Posez au moins ${needed} points (${sketch.points.length} pour l’instant).`;
  }

  /*
   * L'auto-intersection n'est refusée que pour une **surface**.
   *
   * Une ligne qui se croise est parfaitement légitime — un itinéraire qui
   * revient sur ses pas —, alors qu'une surface qui se croise n'a pas
   * d'intérieur défini et se dessinerait n'importe comment. Contrairement aux
   * zones, le serveur ne prononcera aucun refus ici : une annotation ne passe
   * pas par `ST_IsValid`, ce contrôle est donc le seul.
   */
  if (sketch.kind === 'AREA' && ringSelfIntersects(sketch.points)) {
    return 'Le contour se croise : reprenez le point fautif avant d’enregistrer.';
  }

  return null;
}

/** Genres proposés, dans l'ordre du domaine. Réexporté pour que l'interface n'importe qu'ici. */
export const SKETCH_KINDS = ANNOTATION_KINDS;
