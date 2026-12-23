import { GEOFENCE_KINDS } from '@sentinel/shared';
import type { GeofenceView } from '@sentinel/shared';
import { describe, expect, it } from 'vitest';

import { distanceM } from '../lib/geofences/geometry';
import type { LngLat } from '../lib/geofences/geometry';
import { addPoint, startCircle, startEdition, startPolygon } from '../lib/geofences/sketch';
import type { Sketch } from '../lib/geofences/sketch';
import {
  ZONE_COLORS,
  sketchBounds,
  sketchToFeatures,
  zoneBounds,
  zoneKindColors,
  zonesToFeatures,
} from '../lib/map/zones';

const A: LngLat = [2.1, 13.5];
const B: LngLat = [2.2, 13.5];
const C: LngLat = [2.2, 13.6];

const SQUARE: [number, number][] = [
  [2.1, 13.5],
  [2.2, 13.5],
  [2.2, 13.6],
  [2.1, 13.6],
  [2.1, 13.5],
];

function zone(over: Partial<GeofenceView> = {}): GeofenceView {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    name: 'Berge interdite',
    kind: 'INTERDITE',
    unitId: null,
    isActive: true,
    createdById: '00000000-0000-4000-8000-000000000002',
    createdAt: '2026-08-30T10:00:00.000Z',
    shape: { type: 'Polygon', coordinates: [SQUARE] },
    areaM2: 12_345,
    ...over,
  };
}

/** Sommets rendus par le croquis, dans l'ordre de leur rang. */
function handles(collection: ReturnType<typeof sketchToFeatures>, role: string): number[] {
  return collection.features
    .filter((feature) => feature.properties.role === role)
    .map((feature) => feature.properties.index);
}

describe('zonesToFeatures', () => {
  it('porte l’identifiant et le type dans des propriétés scalaires', () => {
    // Les expressions MapLibre ne lisent que des scalaires : un objet imbriqué
    // y serait invisible, et la zone s'afficherait sans couleur.
    const [feature] = zonesToFeatures([zone()]).features;

    expect(feature?.properties).toMatchObject({
      geofenceId: '00000000-0000-4000-8000-000000000001',
      kind: 'INTERDITE',
      actif: true,
    });
    expect(feature?.geometry.coordinates).toEqual([SQUARE]);
  });

  it('écrit « inactive » dans le libellé', () => {
    // PRD.md §5 : la couleur — ici le pointillé — n'est jamais seule à porter
    // l'information. « Pourquoi cette zone ne déclenche rien » est exactement
    // la question qu'on se pose devant un contour qu'on croit actif.
    const [feature] = zonesToFeatures([zone({ isActive: false })]).features;

    expect(feature?.properties.libelle).toBe('Berge interdite (inactive)');
    expect(feature?.properties.actif).toBe(false);
  });

  it('garde les zones inactives dans la collection', () => {
    // Les écarter les rendrait inatteignables au moment de les réactiver.
    expect(zonesToFeatures([zone({ isActive: false })]).features).toHaveLength(1);
  });
});

describe('zoneBounds', () => {
  it('rend l’emprise de l’enveloppe', () => {
    expect(zoneBounds(zone())).toEqual([2.1, 13.5, 2.2, 13.6]);
  });
});

describe('sketchToFeatures — polygone', () => {
  it('prolonge le tracé jusqu’au curseur', () => {
    // Sans cela, la surface sauterait d'un clic à l'autre au lieu de se
    // refermer devant l'opérateur.
    const collection = sketchToFeatures(addPoint(addPoint(startPolygon(), A), B), C);

    const trace = collection.features.find((feature) => feature.properties.role === 'trace');

    expect(trace?.geometry.type).toBe('Polygon');
    // Trois sommets dessinés plus la fermeture, dont le curseur.
    expect(trace?.geometry.type === 'Polygon' ? trace.geometry.coordinates[0] : []).toHaveLength(4);
  });

  it('ne pose de poignée que sur les sommets réellement posés', () => {
    // Une poignée sous le pointeur se saisirait elle-même au clic suivant.
    const collection = sketchToFeatures(addPoint(addPoint(startPolygon(), A), B), C);

    expect(handles(collection, 'sommet')).toEqual([0, 1]);
  });

  it('trace un segment tant qu’il n’y a que deux sommets', () => {
    // Deux points n'enferment rien : sans ce segment, le premier côté serait
    // invisible jusqu'au troisième clic.
    const collection = sketchToFeatures(addPoint(addPoint(startPolygon(), A), B), null);

    expect(collection.features[0]?.geometry.type).toBe('LineString');
  });

  it('n’offre pas de poignée de milieu pendant la création', () => {
    // Les sommets s'ajoutent au bout par un simple clic : une poignée entre
    // chaque paire couvrirait le tracé de points qui ne veulent pas dire la
    // même chose.
    const collection = sketchToFeatures(
      addPoint(addPoint(addPoint(startPolygon(), A), B), C),
      null,
    );

    expect(handles(collection, 'milieu')).toEqual([]);
  });
});

describe('sketchToFeatures — édition', () => {
  const edition = startEdition(zone());

  it('pose une poignée de milieu par côté, fermeture comprise', () => {
    // Le côté de retour en a une aussi : c'est un côté comme les autres, et
    // l'oublier rendrait un quart du tracé impossible à densifier.
    expect(handles(sketchToFeatures(edition, null), 'milieu')).toEqual([0, 1, 2, 3]);
  });

  it('ignore le curseur', () => {
    // Le tracé est complet ; un sommet flottant n'aurait aucun sens.
    const avec = sketchToFeatures(edition, C);
    const sans = sketchToFeatures(edition, null);

    expect(avec).toEqual(sans);
  });
});

describe('sketchToFeatures — cercle', () => {
  it('dessine le rayon suivi par le curseur tant qu’il n’est pas fixé', () => {
    // C'est le geste entier : sans aperçu, le second clic serait une devinette.
    const collection = sketchToFeatures(addPoint(startCircle(), A), B);
    const trace = collection.features.find((feature) => feature.properties.role === 'trace');
    const ring = (trace?.geometry.type === 'Polygon' ? trace.geometry.coordinates[0] : []) ?? [];

    expect(ring.length).toBeGreaterThan(16);
    for (const point of ring) {
      expect(distanceM(A, point)).toBeCloseTo(distanceM(A, B), 1);
    }
  });

  it('montre le centre seul avant que le rayon n’existe', () => {
    const collection = sketchToFeatures(addPoint(startCircle(), A), null);

    expect(collection.features).toHaveLength(1);
    expect(collection.features[0]?.properties.role).toBe('sommet');
  });

  it('ne rend rien tant que le centre n’est pas posé', () => {
    expect(sketchToFeatures(startCircle(), A).features).toEqual([]);
  });
});

describe('sketchToFeatures — sans tracé', () => {
  it('rend une collection vide', () => {
    expect(sketchToFeatures(null, A).features).toEqual([]);
  });
});

describe('sketchBounds', () => {
  it('couvre le disque entier, pas seulement son centre', () => {
    const sketch: Sketch = { tool: 'cercle', center: A, radiusM: 1_000 };
    const bounds = sketchBounds(sketch);

    expect(bounds?.[0]).toBeLessThan(A[0]);
    expect(bounds?.[2]).toBeGreaterThan(A[0]);
  });

  it('rend null sur un tracé vide', () => {
    expect(sketchBounds(startPolygon())).toBeNull();
    expect(sketchBounds(startCircle())).toBeNull();
  });
});

describe('palette des zones', () => {
  it('donne une couleur à chaque type du domaine', () => {
    // Un type ajouté sans couleur se dessinerait dans le repli, sans que rien
    // ne le signale.
    for (const kind of GEOFENCE_KINDS) {
      expect(ZONE_COLORS[kind]).toMatch(/^#[0-9a-f]{6}$/i);
    }

    expect(zoneKindColors()).toHaveLength(GEOFENCE_KINDS.length);
  });
});
