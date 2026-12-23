// Le tracé en cours de dessin, et rien d'autre (TASKS.md 7.7).
//
// Un réducteur pur : la carte n'émet que des **gestes géographiques** — « un
// point a été cliqué ici », « le sommet 3 a été lâché là » — et c'est ce module
// qui décide ce qu'ils veulent dire. Le même clic pose un sommet de polygone,
// le centre d'un cercle ou son rayon selon l'outil en cours ; MapLibre n'a pas
// à le savoir, et le savoir l'aurait rendu intestable.
//
// **Le tracé de travail est ouvert.** Un anneau GeoJSON répète son premier
// point à la fin (RFC 7946 §3.1.6) ; le porter sous cette forme obligerait
// chaque geste — déplacer, insérer, supprimer — à réserver un cas particulier
// au sommet dédoublé, et il suffirait d'en oublier un pour produire un anneau
// que PostGIS refuse. La fermeture est faite une fois, au dernier moment, par
// `shapeOf`.

import {
  GEOFENCE_MAX_RADIUS_M,
  GEOFENCE_MAX_VERTICES,
  GEOFENCE_MIN_RADIUS_M,
} from '@sentinel/shared';
import type { GeofenceShape, GeofenceView } from '@sentinel/shared';

import { distanceM, ringSelfIntersects } from './geometry';
import type { LngLat } from './geometry';

/**
 * Sommets minimaux d'une enveloppe.
 *
 * Trois, pas quatre : le quatrième point de la RFC est la répétition du
 * premier, ajoutée à la fermeture. Un « triangle » de deux sommets est un
 * segment, qui n'a pas d'intérieur — donc aucun véhicule ne peut y entrer.
 */
export const MIN_VERTICES = 3;

/**
 * Tracé en cours.
 *
 * Trois formes, trois intentions : dessiner un polygone, dessiner un cercle,
 * reprendre l'enveloppe d'une zone existante. La troisième porte l'identifiant
 * de la zone reprise — sans lui, l'enregistrement ne saurait pas quelle zone
 * modifier — et ses **trous**, qu'elle traverse sans y toucher.
 */
export type Sketch =
  | { readonly tool: 'polygone'; readonly vertices: readonly LngLat[] }
  | { readonly tool: 'cercle'; readonly center: LngLat | null; readonly radiusM: number | null }
  | {
      readonly tool: 'edition';
      readonly geofenceId: string;
      readonly vertices: readonly LngLat[];
      /**
       * Anneaux intérieurs de la zone reprise, recopiés tels quels.
       *
       * Les outils de dessin n'en produisent aucun ; une zone peut néanmoins en
       * porter, écrite par l'API. Les perdre à la première correction de tracé
       * changerait la zone bien au-delà de ce que l'opérateur a demandé.
       */
      readonly holes: readonly (readonly LngLat[])[];
    };

/** Vrai pour les tracés faits de sommets — polygone en cours, ou enveloppe reprise. */
export function hasVertices(
  sketch: Sketch,
): sketch is Extract<Sketch, { vertices: readonly LngLat[] }> {
  return sketch.tool !== 'cercle';
}

/** Sommets du tracé, ou liste vide pour un cercle. */
export function verticesOf(sketch: Sketch): readonly LngLat[] {
  return hasVertices(sketch) ? sketch.vertices : [];
}

export function startPolygon(): Sketch {
  return { tool: 'polygone', vertices: [] };
}

export function startCircle(): Sketch {
  return { tool: 'cercle', center: null, radiusM: null };
}

/**
 * Reprend l'enveloppe d'une zone existante.
 *
 * Le dernier point de l'anneau est retiré : c'est la répétition du premier, et
 * la garder ferait un sommet fantôme, superposé à un autre, que l'opérateur
 * déplacerait sans comprendre pourquoi le tracé s'ouvre.
 *
 * Une zone née d'un cercle est reprise comme ce qu'elle est devenue en base :
 * un polygone de plusieurs dizaines de sommets. La conversion n'est pas
 * réversible (`shared/geofences.ts`) — il n'y a plus de centre ni de rayon à
 * retrouver.
 */
export function startEdition(zone: GeofenceView): Sketch {
  const [envelope = [], ...holes] = zone.shape.coordinates;
  const vertices = envelope.slice(0, -1).map(([lon, lat]): LngLat => [lon, lat]);

  return {
    tool: 'edition',
    geofenceId: zone.id,
    vertices,
    holes: holes.map((hole) => hole.map(([lon, lat]): LngLat => [lon, lat])),
  };
}

const samePoint = (a: LngLat, b: LngLat): boolean => a[0] === b[0] && a[1] === b[1];

/**
 * Un point cliqué sur la carte.
 *
 * Polygone : un sommet de plus, sauf s'il tombe exactement sur le précédent —
 * ce que produit un double-clic, dont MapLibre émet les deux clics aux mêmes
 * coordonnées. Un sommet dédoublé rend un anneau que PostGIS refuse, pour une
 * faute que l'opérateur n'a pas conscience d'avoir commise.
 *
 * Cercle : le premier point est le centre, le second fixe le rayon. Passé
 * celui-là, les clics ne font plus rien — le tracé est complet, et le
 * reprendre passe par `undo`.
 *
 * Édition : rien. Un tracé repris se corrige sommet par sommet ; ajouter un
 * point en bout d'enveloppe sur un clic de carte transformerait un
 * déplacement de vue manqué en modification de zone.
 */
export function addPoint(sketch: Sketch, point: LngLat): Sketch {
  if (sketch.tool === 'polygone') {
    const last = sketch.vertices.at(-1);
    if (last !== undefined && samePoint(last, point)) return sketch;

    return { ...sketch, vertices: [...sketch.vertices, point] };
  }

  if (sketch.tool === 'cercle') {
    if (sketch.center === null) return { ...sketch, center: point };
    if (sketch.radiusM !== null) return sketch;

    return { ...sketch, radiusM: distanceM(sketch.center, point) };
  }

  return sketch;
}

/**
 * Fixe le rayon d'un cercle en cours, en mètres — saisi au clavier plutôt que
 * déduit d'un second point cliqué.
 *
 * Sans effet hors cercle, ou tant que le centre n'est pas posé : un rayon sans
 * centre ne veut rien dire, et `addPoint` refuserait de toute façon le geste
 * équivalent à la souris. Contrairement à `addPoint`, un rayon déjà fixé se
 * remplace — c'est un champ de formulaire qu'on corrige, pas un clic qu'on ne
 * peut pas défaire.
 */
export function setRadius(sketch: Sketch, radiusM: number): Sketch {
  if (sketch.tool !== 'cercle' || sketch.center === null) return sketch;

  return { ...sketch, radiusM };
}

/**
 * Défait le dernier geste.
 *
 * Le rayon d'abord, le centre ensuite : c'est l'ordre dans lequel ils ont été
 * posés. Sur une édition, il n'y a rien à défaire ici — le rétablissement du
 * tracé d'origine se fait en abandonnant la modification.
 */
export function undo(sketch: Sketch): Sketch {
  if (sketch.tool === 'polygone') return { ...sketch, vertices: sketch.vertices.slice(0, -1) };

  if (sketch.tool === 'cercle') {
    if (sketch.radiusM !== null) return { ...sketch, radiusM: null };
    return { ...sketch, center: null };
  }

  return sketch;
}

/** Déplace un sommet. Un index hors bornes laisse le tracé intact. */
export function moveVertex(sketch: Sketch, index: number, point: LngLat): Sketch {
  if (!hasVertices(sketch) || index < 0 || index >= sketch.vertices.length) return sketch;

  const vertices = sketch.vertices.map((vertex, i) => (i === index ? point : vertex));

  return { ...sketch, vertices };
}

/**
 * Insère un sommet **après** `index`.
 *
 * C'est la poignée du milieu du côté `index → index + 1` : le nouveau sommet
 * prend sa place dans l'ordre de parcours, sans quoi le côté se replierait sur
 * lui-même et le tracé deviendrait invalide au premier ajout.
 */
export function insertVertex(sketch: Sketch, index: number, point: LngLat): Sketch {
  if (!hasVertices(sketch) || index < 0 || index >= sketch.vertices.length) return sketch;
  if (sketch.vertices.length >= GEOFENCE_MAX_VERTICES) return sketch;

  const vertices = [...sketch.vertices];
  vertices.splice(index + 1, 0, point);

  return { ...sketch, vertices };
}

/**
 * Supprime un sommet, jamais en dessous du minimum.
 *
 * Refuser plutôt que d'accepter et de rendre un tracé invalide : l'opérateur
 * voit son sommet rester en place, ce qui se comprend, au lieu de voir le
 * bouton d'enregistrement s'éteindre sans explication.
 */
export function removeVertex(sketch: Sketch, index: number): Sketch {
  if (!hasVertices(sketch) || index < 0 || index >= sketch.vertices.length) return sketch;
  if (sketch.vertices.length <= MIN_VERTICES) return sketch;

  return { ...sketch, vertices: sketch.vertices.filter((_, i) => i !== index) };
}

/** Ferme un anneau : le premier point est répété en dernier (RFC 7946 §3.1.6). */
export function closedRing(vertices: readonly LngLat[]): [number, number][] {
  const ring = vertices.map(([lon, lat]): [number, number] => [lon, lat]);
  const first = ring[0];
  if (first !== undefined) ring.push([first[0], first[1]]);

  return ring;
}

/**
 * Forme prête à partir au serveur, ou `null` si le tracé n'est pas complet.
 *
 * Le cercle part **en cercle**, pas en polygone : c'est le serveur qui le
 * convertit, avec un `ST_Buffer` en mètres sur une `geography`. Envoyer
 * l'aperçu à sa place enverrait une ellipse dessinée par le navigateur, et la
 * décision de conversion existerait alors en deux endroits.
 */
export function shapeOf(sketch: Sketch): GeofenceShape | null {
  if (sketch.tool === 'cercle') {
    if (sketch.center === null || sketch.radiusM === null) return null;

    return {
      type: 'Circle',
      center: [sketch.center[0], sketch.center[1]],
      radiusM: sketch.radiusM,
    };
  }

  if (sketch.vertices.length < MIN_VERTICES) return null;

  const holes = sketch.tool === 'edition' ? sketch.holes : [];

  return {
    type: 'Polygon',
    coordinates: [
      closedRing(sketch.vertices),
      // Les trous arrivent déjà fermés de l'API ; les rouvrir pour les refermer
      // ne ferait qu'ajouter une occasion de se tromper.
      ...holes.map((hole) => hole.map(([lon, lat]): [number, number] => [lon, lat])),
    ],
  };
}

/**
 * Ce qui manque au tracé pour être enregistrable, dit à l'opérateur.
 *
 * `null` quand il n'y a rien à redire. Une phrase, sinon — jamais un booléen :
 * un bouton grisé sans motif est la façon la plus sûre de faire recommencer
 * trois fois le même tracé. Les seuils sont lus dans `@sentinel/shared`, pour
 * que le message ne puisse pas annoncer une limite différente de celle que le
 * serveur appliquera.
 */
export function sketchIssue(sketch: Sketch): string | null {
  if (sketch.tool === 'cercle') {
    if (sketch.center === null) return 'Cliquez sur la carte pour poser le centre.';
    if (sketch.radiusM === null) return 'Cliquez une seconde fois pour fixer le rayon.';
    if (sketch.radiusM < GEOFENCE_MIN_RADIUS_M) {
      return `Rayon trop petit : ${GEOFENCE_MIN_RADIUS_M} m au minimum.`;
    }
    if (sketch.radiusM > GEOFENCE_MAX_RADIUS_M) {
      return `Rayon trop grand : ${GEOFENCE_MAX_RADIUS_M / 1000} km au maximum.`;
    }

    return null;
  }

  const count = sketch.vertices.length;

  if (count < MIN_VERTICES) {
    return `Posez au moins ${MIN_VERTICES} sommets (${count} pour l’instant).`;
  }
  // Le sommet de fermeture compte dans le plafond du serveur, d'où le `- 1`.
  if (count > GEOFENCE_MAX_VERTICES - 1) {
    return `Tracé trop détaillé : ${GEOFENCE_MAX_VERTICES} sommets au maximum.`;
  }
  if (ringSelfIntersects(sketch.vertices)) {
    return 'Le tracé se croise : reprenez le sommet fautif avant d’enregistrer.';
  }

  return null;
}
