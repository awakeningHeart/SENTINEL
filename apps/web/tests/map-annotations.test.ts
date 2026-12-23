import { ANNOTATION_KINDS } from '@sentinel/shared';
import type { AnnotationView } from '@sentinel/shared';
import { describe, expect, it } from 'vitest';

import {
  ANNOTATION_LAYERS,
  ANNOTATION_SOURCE,
  NO_ANNOTATION_SELECTION,
  annotationLayerSpecs,
  annotationSelectionFilter,
  annotationsToFeatures,
} from '../lib/map/annotations';

function annotation(over: Partial<AnnotationView> = {}): AnnotationView {
  return {
    id: '11111111-0000-4000-8000-000000000001',
    kind: 'MARKER',
    label: 'Point de rendez-vous',
    geometry: { type: 'Point', coordinates: [2.1, 13.5] },
    unitId: '22222222-0000-4000-8000-000000000001',
    authorId: '33333333-0000-4000-8000-000000000001',
    authorName: 'Opérateur Niamey',
    expiresAt: null,
    createdAt: '2026-08-30T10:00:00.000Z',
    ...over,
  };
}

/** Vue « données » d'une couche, comme dans les autres tests de couches. */
type LayerDocument = {
  readonly id: string;
  readonly source?: string;
  readonly filter?: unknown;
  readonly layout?: Record<string, unknown>;
  readonly paint?: Record<string, unknown>;
};

const layers = annotationLayerSpecs() as unknown as readonly LayerDocument[];
const layerOf = (id: string): LayerDocument | undefined => layers.find((layer) => layer.id === id);

describe('annotationsToFeatures', () => {
  it('porte le libellé, qui est ce qui fait l’annotation', () => {
    // PRD.md §2 F6 : « marqueur, ligne, zone libre **+ libellé** ». Un trait sans
    // texte ne serait qu'un trait de plus sur une carte qui en porte déjà.
    const [feature] = annotationsToFeatures([annotation()]).features;

    expect(feature?.properties).toEqual({
      annotationId: '11111111-0000-4000-8000-000000000001',
      kind: 'MARKER',
      libelle: 'Point de rendez-vous',
    });
  });

  it('transmet la géométrie telle que le serveur l’a rendue', () => {
    // Aucune conversion côté client : la carte dessine ce que la base contient.
    const line = annotation({
      kind: 'LINE',
      geometry: {
        type: 'LineString',
        coordinates: [
          [2.0, 13.4],
          [2.2, 13.6],
        ],
      },
    });

    expect(annotationsToFeatures([line]).features[0]?.geometry).toEqual(line.geometry);
  });

  it('rend une collection vide sans annotation', () => {
    expect(annotationsToFeatures([]).features).toEqual([]);
  });
});

describe('couches', () => {
  it('lisent toutes la source des annotations', () => {
    for (const layer of layers) expect(layer.source).toBe(ANNOTATION_SOURCE);
  });

  it('séparent les trois genres par le type de géométrie', () => {
    /*
     * Le filtre porte sur `geometry-type` et non sur `kind` : c'est la forme
     * réelle du trait qui décide de la couche qui le dessine. Filtrer sur le
     * genre laisserait une incohérence entre les deux — qu'une union discriminée
     * interdit à la frontière — se traduire par un trait invisible.
     */
    expect(layerOf(ANNOTATION_LAYERS.fill)?.filter).toEqual(['==', ['geometry-type'], 'Polygon']);
    expect(layerOf(ANNOTATION_LAYERS.points)?.filter).toEqual(['==', ['geometry-type'], 'Point']);
    expect(layerOf(ANNOTATION_LAYERS.line)?.filter).toEqual(['!=', ['geometry-type'], 'Point']);
  });

  it('distinguent une annotation d’une zone par le trait, pas par la couleur', () => {
    // Pointillé : la distinction tient en niveaux de gris, et l'encre ne dit
    // rien de sémantique — une annotation n'est ni un état ni une règle.
    expect(layerOf(ANNOTATION_LAYERS.line)?.paint?.['line-dasharray']).toBeDefined();
    expect(layerOf(ANNOTATION_LAYERS.line)?.paint?.['line-color']).toBe('#ece7d2');
  });

  it('n’entourent aucune annotation par défaut', () => {
    expect(layerOf(ANNOTATION_LAYERS.halo)?.filter).toEqual(NO_ANNOTATION_SELECTION);
  });

  it('affichent le libellé avec la seule police embarquée', () => {
    expect(layerOf(ANNOTATION_LAYERS.labels)?.layout?.['text-font']).toEqual(['Noto Sans Regular']);
    expect(layerOf(ANNOTATION_LAYERS.labels)?.layout?.['text-field']).toEqual(['get', 'libelle']);
  });
});

describe('annotationSelectionFilter', () => {
  it('n’entoure rien sans sélection', () => {
    expect(annotationSelectionFilter(null)).toEqual(NO_ANNOTATION_SELECTION);
  });

  it('isole l’annotation désignée par son identifiant', () => {
    expect(annotationSelectionFilter('abc')).toEqual(['==', ['get', 'annotationId'], 'abc']);
  });
});

describe('genres du domaine', () => {
  it('en compte trois, ceux du PRD', () => {
    expect([...ANNOTATION_KINDS]).toEqual(['MARKER', 'LINE', 'AREA']);
  });
});
