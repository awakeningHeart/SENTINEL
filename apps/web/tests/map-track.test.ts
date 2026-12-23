import type { PositionPoint } from '@sentinel/shared';
import { describe, expect, it } from 'vitest';

import type { Frame } from '../lib/history/replay';
import {
  REPLAY_ICONS,
  REPLAY_LAYER,
  REPLAY_SOURCE,
  TRACK_LAYERS,
  TRACK_SOURCE,
  frameToFeature,
  replayLayerSpec,
  trackBounds,
  trackLayerSpecs,
  trackToFeatures,
} from '../lib/map/track';

function point(lon: number, lat: number): PositionPoint {
  return {
    deviceTime: '2026-08-30T10:00:00.000Z',
    serverTime: '2026-08-30T10:00:01.000Z',
    lat,
    lon,
    speedKmh: 40,
    headingDeg: 90,
    hdop: 1,
    batteryPct: 80,
    ignition: true,
    seq: null,
  };
}

function frame(over: Partial<Frame> = {}): Frame {
  return {
    lat: 13.5,
    lon: 2.1,
    headingDeg: 90,
    speedKmh: 40,
    atMs: 0,
    index: 0,
    holding: false,
    ageMs: 0,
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

const layers = trackLayerSpecs() as unknown as readonly LayerDocument[];
const layerOf = (id: string): LayerDocument | undefined => layers.find((layer) => layer.id === id);

describe('trackToFeatures', () => {
  it('rend la ligne et ses deux bornes nommées', () => {
    // Sur une trace qui se recoupe, rien d'autre ne dit dans quel sens elle a
    // été parcourue — et c'est la première question qu'on se pose.
    const collection = trackToFeatures([point(2.0, 13.5), point(2.1, 13.6)]);

    expect(collection.features.map((feature) => feature.properties.role)).toEqual([
      'trace',
      'depart',
      'arrivee',
    ]);
    expect(collection.features[1]?.properties.libelle).toBe('Départ');
    expect(collection.features[0]?.geometry.coordinates).toEqual([
      [2.0, 13.5],
      [2.1, 13.6],
    ]);
  });

  it('ne trace pas de ligne pour un point unique', () => {
    // Un véhicule qui n'a émis qu'une fois dans la fenêtre : la borne reste, la
    // ligne n'a pas lieu d'être.
    const collection = trackToFeatures([point(2.0, 13.5)]);

    expect(collection.features).toHaveLength(1);
    expect(collection.features[0]?.properties.role).toBe('depart');
  });

  it('rend une collection vide sans point', () => {
    expect(trackToFeatures([]).features).toEqual([]);
  });
});

describe('frameToFeature', () => {
  it('choisit la flèche quand le cap est connu', () => {
    const collection = frameToFeature(frame());

    expect(collection.features[0]?.properties).toEqual({
      icone: REPLAY_ICONS.heading,
      headingDeg: 90,
    });
  });

  it('choisit le disque quand le cap est inconnu', () => {
    // Un véhicule à l'arrêt cap inconnu et un véhicule roulant plein nord ne
    // doivent pas se dessiner pareil, même en rejeu.
    const collection = frameToFeature(frame({ headingDeg: null }));

    expect(collection.features[0]?.properties).toEqual({
      icone: REPLAY_ICONS.plain,
      headingDeg: 0,
    });
  });

  it('rend une collection vide sans image', () => {
    expect(frameToFeature(null).features).toEqual([]);
  });
});

describe('trackBounds', () => {
  it('rend l’emprise dans l’ordre attendu par fitBounds', () => {
    expect(trackBounds([point(2.0, 13.4), point(2.2, 13.6)])).toEqual([2.0, 13.4, 2.2, 13.6]);
  });

  it('rend null sans point', () => {
    expect(trackBounds([])).toBeNull();
  });
});

describe('couches', () => {
  it('lisent la source de la trace', () => {
    for (const layer of layers) expect(layer.source).toBe(TRACK_SOURCE);
  });

  it('séparent la ligne de ses bornes', () => {
    expect(layerOf(TRACK_LAYERS.line)?.filter).toEqual(['==', ['get', 'role'], 'trace']);
    expect(layerOf(TRACK_LAYERS.bounds)?.filter).toEqual(['!=', ['get', 'role'], 'trace']);
  });

  it('nomment les bornes avec la seule police embarquée', () => {
    // Le style hors ligne n'en porte qu'une : en réclamer une autre afficherait
    // des libellés vides, avec pour seul signe un 404 en console.
    expect(layerOf(TRACK_LAYERS.labels)?.layout?.['text-font']).toEqual(['Noto Sans Regular']);
  });

  it('oriente le marqueur de rejeu sur le nord vrai', () => {
    // Aligné sur l'écran, le marqueur afficherait un cap faux dès que
    // l'opérateur fait pivoter la carte.
    const spec = replayLayerSpec() as unknown as LayerDocument;

    expect(spec.id).toBe(REPLAY_LAYER);
    expect(spec.source).toBe(REPLAY_SOURCE);
    expect(spec.layout?.['icon-rotation-alignment']).toBe('map');
    expect(spec.layout?.['icon-rotate']).toEqual(['get', 'headingDeg']);
  });
});
