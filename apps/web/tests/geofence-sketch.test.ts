import { GEOFENCE_MAX_RADIUS_M, GEOFENCE_MIN_RADIUS_M } from '@sentinel/shared';
import type { GeofenceView } from '@sentinel/shared';
import { describe, expect, it } from 'vitest';

import type { LngLat } from '../lib/geofences/geometry';
import {
  MIN_VERTICES,
  addPoint,
  closedRing,
  insertVertex,
  moveVertex,
  removeVertex,
  setRadius,
  shapeOf,
  sketchIssue,
  startCircle,
  startEdition,
  startPolygon,
  undo,
  verticesOf,
} from '../lib/geofences/sketch';
import type { Sketch } from '../lib/geofences/sketch';

const A: LngLat = [2.1, 13.5];
const B: LngLat = [2.2, 13.5];
const C: LngLat = [2.2, 13.6];
const D: LngLat = [2.1, 13.6];

/** Un polygone en cours de tracé, à `points` sommets. */
function polygon(points: readonly LngLat[]): Sketch {
  return points.reduce<Sketch>((sketch, point) => addPoint(sketch, point), startPolygon());
}

function zone(coordinates: [number, number][][]): GeofenceView {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    name: 'Berge interdite',
    kind: 'INTERDITE',
    unitId: null,
    isActive: true,
    createdById: '00000000-0000-4000-8000-000000000002',
    createdAt: '2026-08-30T10:00:00.000Z',
    shape: { type: 'Polygon', coordinates },
    areaM2: 12_345,
  };
}

describe('tracé de polygone', () => {
  it('ajoute un sommet par clic', () => {
    expect(verticesOf(polygon([A, B, C]))).toEqual([A, B, C]);
  });

  it('ignore un clic posé exactement sur le sommet précédent', () => {
    // C'est ce que produit un double-clic : MapLibre émet les deux clics aux
    // mêmes coordonnées. Un sommet dédoublé rend un anneau que PostGIS refuse,
    // pour une faute que l'opérateur n'a pas conscience d'avoir commise.
    expect(verticesOf(polygon([A, B, B]))).toEqual([A, B]);
  });

  it('défait le dernier sommet', () => {
    expect(verticesOf(undo(polygon([A, B, C])))).toEqual([A, B]);
  });

  it('déplace un sommet désigné par son rang', () => {
    expect(verticesOf(moveVertex(polygon([A, B, C]), 1, D))).toEqual([A, D, C]);
  });

  it('laisse le tracé intact sur un rang hors bornes', () => {
    // Un rang venu de la carte peut être périmé d'un rendu : mieux vaut ne rien
    // faire que déplacer un sommet au hasard.
    const sketch = polygon([A, B, C]);

    expect(verticesOf(moveVertex(sketch, 7, D))).toEqual([A, B, C]);
    expect(verticesOf(moveVertex(sketch, -1, D))).toEqual([A, B, C]);
  });
});

describe('sommets d’une enveloppe', () => {
  it('insère après le rang désigné', () => {
    // La poignée du côté « 0 → 1 » pose son sommet entre les deux, sans quoi
    // le côté se replierait sur lui-même.
    expect(verticesOf(insertVertex(polygon([A, B, C]), 0, D))).toEqual([A, D, B, C]);
  });

  it('supprime un sommet', () => {
    expect(verticesOf(removeVertex(polygon([A, B, C, D]), 1))).toEqual([A, C, D]);
  });

  it('refuse de descendre sous le minimum', () => {
    // Refuser plutôt qu'accepter et rendre un tracé invalide : l'opérateur voit
    // son sommet rester en place, ce qui se comprend.
    const triangle = polygon([A, B, C]);

    expect(verticesOf(removeVertex(triangle, 0))).toHaveLength(MIN_VERTICES);
  });
});

describe('tracé de cercle', () => {
  it('prend le premier clic pour centre et le second pour rayon', () => {
    const sketch = addPoint(addPoint(startCircle(), A), B);

    expect(sketch).toMatchObject({ tool: 'cercle', center: A });
    expect(sketch.tool === 'cercle' ? sketch.radiusM : null).toBeGreaterThan(10_000);
  });

  it('n’écoute plus les clics une fois le rayon fixé', () => {
    // Le geste est terminé ; un troisième clic sur la carte servirait à autre
    // chose, et redimensionner en silence serait une modification invisible.
    const fixed = addPoint(addPoint(startCircle(), A), B);
    const rayon = fixed.tool === 'cercle' ? fixed.radiusM : null;

    const after = addPoint(fixed, C);

    expect(after.tool === 'cercle' ? after.radiusM : null).toBe(rayon);
  });

  it('défait le rayon avant le centre', () => {
    const fixed = addPoint(addPoint(startCircle(), A), B);

    expect(undo(fixed)).toMatchObject({ center: A, radiusM: null });
    expect(undo(undo(fixed))).toMatchObject({ center: null, radiusM: null });
  });
});

describe('setRadius', () => {
  it('fixe le rayon une fois le centre posé', () => {
    const centred = addPoint(startCircle(), A);

    expect(setRadius(centred, 500)).toMatchObject({ center: A, radiusM: 500 });
  });

  it('remplace un rayon déjà fixé, contrairement à un clic', () => {
    // C'est la différence avec `addPoint` : un champ de formulaire se corrige,
    // un second clic sur la carte ne redimensionne pas un cercle déjà tracé.
    const fixed = addPoint(addPoint(startCircle(), A), B);

    expect(setRadius(fixed, 250)).toMatchObject({ center: A, radiusM: 250 });
  });

  it('ne fait rien sans centre', () => {
    expect(setRadius(startCircle(), 500)).toEqual(startCircle());
  });

  it('ne fait rien hors cercle', () => {
    const sketch = polygon([A, B, C]);

    expect(setRadius(sketch, 500)).toBe(sketch);
  });
});

describe('reprise d’une enveloppe existante', () => {
  it('retire le sommet de fermeture', () => {
    // Le garder poserait un sommet fantôme superposé au premier, que
    // l'opérateur déplacerait sans comprendre pourquoi le tracé s'ouvre.
    const sketch = startEdition(
      zone([
        [
          [2.1, 13.5],
          [2.2, 13.5],
          [2.2, 13.6],
          [2.1, 13.5],
        ],
      ]),
    );

    expect(verticesOf(sketch)).toEqual([A, B, C]);
  });

  it('conserve les trous et les rend au tracé enregistré', () => {
    // Les outils de dessin n'en produisent aucun, mais l'API peut en écrire :
    // les perdre à la première correction changerait la zone bien au-delà de ce
    // qui a été demandé.
    const hole: [number, number][] = [
      [2.12, 13.52],
      [2.13, 13.52],
      [2.13, 13.53],
      [2.12, 13.52],
    ];

    const sketch = startEdition(
      zone([
        [
          [2.1, 13.5],
          [2.2, 13.5],
          [2.2, 13.6],
          [2.1, 13.5],
        ],
        hole,
      ]),
    );

    expect(shapeOf(sketch)).toEqual({
      type: 'Polygon',
      coordinates: [
        [
          [2.1, 13.5],
          [2.2, 13.5],
          [2.2, 13.6],
          [2.1, 13.5],
        ],
        hole,
      ],
    });
  });

  it('n’ajoute pas de sommet sur un clic de carte', () => {
    // Un déplacement de vue manqué ne doit pas se transformer en modification
    // de zone : un tracé repris se corrige sommet par sommet.
    const sketch = startEdition(
      zone([
        [
          [2.1, 13.5],
          [2.2, 13.5],
          [2.2, 13.6],
          [2.1, 13.5],
        ],
      ]),
    );

    expect(verticesOf(addPoint(sketch, D))).toHaveLength(3);
  });
});

describe('closedRing', () => {
  it('répète le premier point à la fin', () => {
    expect(closedRing([A, B, C])).toEqual([A, B, C, A]);
  });
});

describe('shapeOf', () => {
  it('ferme l’anneau d’un polygone', () => {
    expect(shapeOf(polygon([A, B, C]))).toEqual({
      type: 'Polygon',
      coordinates: [[A, B, C, A]],
    });
  });

  it('envoie un cercle en cercle, pas en polygone', () => {
    // La conversion appartient au serveur (`ST_Buffer` en mètres sur une
    // `geography`). Envoyer l'aperçu du navigateur ferait exister la décision
    // en deux endroits, et enregistrerait une ellipse.
    const sketch = addPoint(addPoint(startCircle(), A), B);

    expect(shapeOf(sketch)).toMatchObject({ type: 'Circle', center: A });
  });

  it('rend null tant que le tracé est incomplet', () => {
    expect(shapeOf(polygon([A, B]))).toBeNull();
    expect(shapeOf(addPoint(startCircle(), A))).toBeNull();
    expect(shapeOf(startCircle())).toBeNull();
  });
});

describe('sketchIssue', () => {
  it('nomme ce qui manque au cercle, dans l’ordre du geste', () => {
    expect(sketchIssue(startCircle())).toMatch(/centre/);
    expect(sketchIssue(addPoint(startCircle(), A))).toMatch(/rayon/);
  });

  it('refuse un rayon sous le seuil du bruit GPS', () => {
    // Sous 20 m, la zone tient dans l'imprécision du GPS : elle déclencherait
    // des franchissements que rien ne justifie.
    const petit: Sketch = { tool: 'cercle', center: A, radiusM: GEOFENCE_MIN_RADIUS_M - 1 };

    expect(sketchIssue(petit)).toMatch(/trop petit/);
  });

  it('refuse un rayon au-delà du plafond', () => {
    const grand: Sketch = { tool: 'cercle', center: A, radiusM: GEOFENCE_MAX_RADIUS_M + 1 };

    expect(sketchIssue(grand)).toMatch(/trop grand/);
  });

  it('compte les sommets manquants', () => {
    expect(sketchIssue(polygon([A, B]))).toMatch(/au moins/);
  });

  it('dit qu’un tracé se croise plutôt que de laisser un bouton gris', () => {
    // C'est le refus que PostGIS opposerait, prononcé avant l'aller-retour et
    // pendant que la souris est encore sur le sommet fautif.
    const noeud = polygon([
      [0, 0],
      [1, 1],
      [1, 0],
      [0, 1],
    ]);

    expect(sketchIssue(noeud)).toMatch(/se croise/);
  });

  it('ne dit rien d’un tracé enregistrable', () => {
    expect(sketchIssue(polygon([A, B, C]))).toBeNull();
    expect(sketchIssue({ tool: 'cercle', center: A, radiusM: 500 })).toBeNull();
  });
});
