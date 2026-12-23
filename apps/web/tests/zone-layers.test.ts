import { GEOFENCE_KINDS } from '@sentinel/shared';
import { describe, expect, it } from 'vitest';

import { ZONE_COLORS } from '../lib/map/zones';
import {
  NO_ZONE_SELECTION,
  SKETCH_LAYERS,
  SKETCH_SOURCE,
  ZONE_LAYERS,
  ZONE_SOURCE,
  sketchLayerSpecs,
  zoneLayerSpecs,
  zoneSelectionFilter,
} from '../lib/map/zone-layers';

/**
 * Vue « données » d'une couche — même lecture qu'en `map-layers.test.ts`.
 *
 * `LayerSpecification` est une union discriminée dont `filter`, `paint` et
 * `layout` ne sont accessibles qu'après avoir prouvé le type de couche. Le
 * test, lui, inspecte la spécification **en tant que document**, ce qu'en fera
 * MapLibre.
 */
type LayerDocument = {
  readonly id: string;
  readonly type: string;
  readonly source?: string;
  readonly filter?: unknown;
  readonly layout?: Record<string, unknown>;
  readonly paint?: Record<string, unknown>;
};

const zoneLayers = zoneLayerSpecs() as unknown as readonly LayerDocument[];
const sketchLayers = sketchLayerSpecs() as unknown as readonly LayerDocument[];

const layerOf = (layers: readonly LayerDocument[], id: string): LayerDocument | undefined =>
  layers.find((layer) => layer.id === id);

describe('couches de zones', () => {
  it('lisent toutes la source des zones', () => {
    for (const layer of zoneLayers) expect(layer.source).toBe(ZONE_SOURCE);
  });

  it('colorent surface et contour depuis la palette du domaine', () => {
    // Un type de zone ajouté au domaine doit se retrouver ici sans qu'on y
    // pense : la couleur est construite depuis `GEOFENCE_KINDS`.
    const fill = JSON.stringify(layerOf(zoneLayers, ZONE_LAYERS.fill)?.paint?.['fill-color']);

    for (const kind of GEOFENCE_KINDS) {
      expect(fill).toContain(kind);
      expect(fill).toContain(ZONE_COLORS[kind]);
    }
  });

  it('distinguent une zone inactive par le trait, pas seulement par la couleur', () => {
    // `line-dasharray` n'accepte pas d'expression pilotée par les données :
    // d'où deux couches, l'une pleine et l'autre pointillée (PRD.md §5).
    const solide = layerOf(zoneLayers, ZONE_LAYERS.outline);
    const pointille = layerOf(zoneLayers, ZONE_LAYERS.dashed);

    expect(solide?.filter).toEqual(['==', ['get', 'actif'], true]);
    expect(pointille?.filter).toEqual(['==', ['get', 'actif'], false]);
    expect(pointille?.paint?.['line-dasharray']).toBeDefined();
  });

  it('n’entourent aucune zone par défaut', () => {
    // Le halo est éteint par un filtre qui ne désigne rien plutôt que par
    // l'ajout et le retrait d'une couche, qui coûteraient un recalcul de style.
    expect(layerOf(zoneLayers, ZONE_LAYERS.halo)?.filter).toEqual(NO_ZONE_SELECTION);
  });

  it('posent le halo sous le contour', () => {
    // Sinon la couleur du type disparaîtrait sous le halo sur la zone désignée.
    const halo = zoneLayers.findIndex((layer) => layer.id === ZONE_LAYERS.halo);
    const outline = zoneLayers.findIndex((layer) => layer.id === ZONE_LAYERS.outline);

    expect(halo).toBeLessThan(outline);
  });

  it('nomment la zone avec la seule police embarquée', () => {
    // Le style hors ligne n'en porte qu'une : réclamer « Noto Sans Bold »
    // afficherait des libellés vides, avec pour seul signe un 404 en console.
    expect(layerOf(zoneLayers, ZONE_LAYERS.label)?.layout?.['text-font']).toEqual([
      'Noto Sans Regular',
    ]);
  });
});

describe('zoneSelectionFilter', () => {
  it('n’entoure rien sans sélection', () => {
    expect(zoneSelectionFilter(null)).toEqual(NO_ZONE_SELECTION);
  });

  it('isole la zone désignée par son identifiant', () => {
    // Sur `geofenceId`, jamais sur l'index du trait : celui-ci change d'une
    // réponse à l'autre.
    expect(zoneSelectionFilter('abc')).toEqual(['==', ['get', 'geofenceId'], 'abc']);
  });
});

describe('couches du croquis', () => {
  it('lisent toutes la source du croquis', () => {
    for (const layer of sketchLayers) expect(layer.source).toBe(SKETCH_SOURCE);
  });

  it('séparent le tracé, les milieux et les sommets', () => {
    expect(layerOf(sketchLayers, SKETCH_LAYERS.fill)?.filter).toEqual([
      '==',
      ['get', 'role'],
      'trace',
    ]);
    expect(layerOf(sketchLayers, SKETCH_LAYERS.midpoints)?.filter).toEqual([
      '==',
      ['get', 'role'],
      'milieu',
    ]);
    expect(layerOf(sketchLayers, SKETCH_LAYERS.vertices)?.filter).toEqual([
      '==',
      ['get', 'role'],
      'sommet',
    ]);
  });

  it('posent les sommets en dernier', () => {
    // Ce sont les seules cibles du dessin : un sommet caché sous le tracé ou
    // sous une poignée de milieu serait insaisissable.
    expect(sketchLayers.at(-1)?.id).toBe(SKETCH_LAYERS.vertices);
  });

  it('donnent aux sommets un rayon visable à la souris', () => {
    const radius = layerOf(sketchLayers, SKETCH_LAYERS.vertices)?.paint?.['circle-radius'];

    expect(typeof radius === 'number' ? radius : 0).toBeGreaterThanOrEqual(5);
  });
});
