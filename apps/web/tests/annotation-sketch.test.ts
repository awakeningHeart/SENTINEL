import { describe, expect, it } from 'vitest';

import {
  MIN_POINTS,
  addPoint,
  geometryOf,
  movePoint,
  removePoint,
  sketchIssue,
  startSketch,
  undo,
} from '../lib/annotations/sketch';
import type { AnnotationSketch } from '../lib/annotations/sketch';
import type { LngLat } from '../lib/geofences/geometry';
import { annotationSketchToFeatures } from '../lib/map/annotations';

const A: LngLat = [2.1, 13.5];
const B: LngLat = [2.2, 13.5];
const C: LngLat = [2.2, 13.6];

/** Un croquis à `points` points, posés dans l'ordre. */
function sketchOf(kind: AnnotationSketch['kind'], points: readonly LngLat[]): AnnotationSketch {
  return points.reduce<AnnotationSketch>(
    (sketch, point) => addPoint(sketch, point),
    startSketch(kind),
  );
}

describe('marqueur', () => {
  it('se déplace au lieu de s’accumuler', () => {
    // Cliquer une seconde fois corrige le premier clic : c'est le geste qu'on
    // attend d'un point unique, et une liste de marqueurs n'aurait pas de sens.
    const sketch = sketchOf('MARKER', [A, B]);

    expect(sketch.points).toEqual([B]);
  });

  it('donne un point GeoJSON', () => {
    expect(geometryOf(sketchOf('MARKER', [A]))).toEqual({
      type: 'Point',
      coordinates: [2.1, 13.5],
    });
  });

  it('réclame un clic tant qu’il n’a rien', () => {
    expect(sketchIssue(startSketch('MARKER'))).toMatch(/Cliquez/);
    expect(geometryOf(startSketch('MARKER'))).toBeNull();
  });
});

describe('ligne', () => {
  it('accumule les points dans l’ordre', () => {
    expect(sketchOf('LINE', [A, B, C]).points).toEqual([A, B, C]);
  });

  it('ignore un clic posé exactement sur le point précédent', () => {
    // C'est ce que produit un double-clic : un segment de longueur nulle.
    expect(sketchOf('LINE', [A, B, B]).points).toEqual([A, B]);
  });

  it('donne une ligne GeoJSON ouverte', () => {
    // Ouverte : une ligne n'est pas un contour, et la refermer inventerait un
    // segment que personne n'a tracé.
    expect(geometryOf(sketchOf('LINE', [A, B]))).toEqual({
      type: 'LineString',
      coordinates: [A, B],
    });
  });

  it('accepte de se croiser', () => {
    /*
     * Un itinéraire qui revient sur ses pas est parfaitement légitime. Seule une
     * **surface** qui se croise n'a pas d'intérieur défini.
     */
    const noeud = sketchOf('LINE', [
      [0, 0],
      [1, 1],
      [1, 0],
      [0, 1],
    ]);

    expect(sketchIssue(noeud)).toBeNull();
  });

  it('réclame deux points', () => {
    expect(sketchIssue(sketchOf('LINE', [A]))).toMatch(/au moins 2/);
  });
});

describe('surface', () => {
  it('ferme l’anneau à l’enregistrement, jamais avant', () => {
    // Le tracé de travail reste ouvert : déplacer ou supprimer un point n'a
    // ainsi jamais à réserver un cas particulier au sommet dédoublé.
    const sketch = sketchOf('AREA', [A, B, C]);

    expect(sketch.points).toHaveLength(3);
    expect(geometryOf(sketch)).toEqual({ type: 'Polygon', coordinates: [[A, B, C, A]] });
  });

  it('refuse un contour qui se croise', () => {
    /*
     * Contrairement aux zones, le serveur ne prononcera aucun refus : une
     * annotation ne passe pas par `ST_IsValid`. Ce contrôle est donc le seul, et
     * son absence laisserait enregistrer une surface que la carte dessinerait
     * n'importe comment.
     */
    const papillon = sketchOf('AREA', [
      [0, 0],
      [1, 1],
      [1, 0],
      [0, 1],
    ]);

    expect(sketchIssue(papillon)).toMatch(/se croise/);
  });

  it('réclame trois sommets', () => {
    expect(sketchIssue(sketchOf('AREA', [A, B]))).toMatch(/au moins 3/);
    expect(geometryOf(sketchOf('AREA', [A, B]))).toBeNull();
  });
});

describe('gestes communs', () => {
  it('défait le dernier point', () => {
    expect(undo(sketchOf('LINE', [A, B, C])).points).toEqual([A, B]);
  });

  it('déplace un point désigné par son rang', () => {
    expect(movePoint(sketchOf('LINE', [A, B]), 0, C).points).toEqual([C, B]);
  });

  it('laisse le tracé intact sur un rang hors bornes', () => {
    // Un rang venu de la carte peut être périmé d'un rendu : mieux vaut ne rien
    // faire que déplacer un point au hasard.
    const sketch = sketchOf('LINE', [A, B]);

    expect(movePoint(sketch, 7, C).points).toEqual([A, B]);
    expect(removePoint(sketch, -1).points).toEqual([A, B]);
  });

  it('refuse de descendre sous le minimum du genre', () => {
    // L'opérateur voit son point rester en place, ce qui se comprend, au lieu de
    // voir le bouton d'enregistrement s'éteindre sans explication.
    for (const kind of ['MARKER', 'LINE', 'AREA'] as const) {
      const minimal = sketchOf(kind, [A, B, C].slice(0, MIN_POINTS[kind]));

      expect(removePoint(minimal, 0).points).toHaveLength(MIN_POINTS[kind]);
    }
  });
});

describe('rendu du croquis', () => {
  it('prolonge une ligne jusqu’au curseur', () => {
    // Sans cela, le segment en cours serait invisible jusqu'au clic suivant.
    const collection = annotationSketchToFeatures(sketchOf('LINE', [A]), B);
    const trace = collection.features.find((feature) => feature.properties.role === 'trace');

    expect(trace?.geometry.type).toBe('LineString');
  });

  it('ne prolonge pas un marqueur', () => {
    // Un point unique n'a rien à prolonger : le curseur n'y ajoute rien.
    const collection = annotationSketchToFeatures(sketchOf('MARKER', [A]), B);

    expect(collection.features).toHaveLength(1);
    expect(collection.features[0]?.properties.role).toBe('sommet');
  });

  it('ferme la surface à l’écran dès trois points, curseur compris', () => {
    const collection = annotationSketchToFeatures(sketchOf('AREA', [A, B]), C);
    const trace = collection.features.find((feature) => feature.properties.role === 'trace');

    expect(trace?.geometry.type).toBe('Polygon');
  });

  it('ne pose de poignée que sur les points réellement posés', () => {
    // Une poignée sous le pointeur se saisirait elle-même au clic suivant.
    const collection = annotationSketchToFeatures(sketchOf('LINE', [A, B]), C);
    const handles = collection.features.filter((feature) => feature.properties.role === 'sommet');

    expect(handles.map((feature) => feature.properties.index)).toEqual([0, 1]);
  });

  it('rend une collection vide sans croquis', () => {
    expect(annotationSketchToFeatures(null, A).features).toEqual([]);
  });
});
