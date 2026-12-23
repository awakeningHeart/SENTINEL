import { VEHICLE_STATUSES } from '@sentinel/shared';
import { describe, expect, it } from 'vitest';

import {
  FLEET_LAYERS,
  FLEET_SOURCE,
  NO_SELECTION,
  PULSE,
  fleetLayerSpecs,
  fleetSourceSpec,
  pulseAt,
  selectionFilter,
} from '../lib/map/layers';
import { STATUS_COLORS, STATUS_PRIORITY } from '../lib/map/status';

/**
 * Vue « données » d'une couche.
 *
 * `LayerSpecification` est une union discriminée : `filter`, `paint` et
 * `layout` n'y sont accessibles qu'après avoir prouvé le type de couche.
 * Le test, lui, inspecte la spécification **en tant que document** — c'est
 * exactement ce que MapLibre en fera. D'où cette lecture structurelle, écrite
 * une fois et commentée, plutôt qu'une cascade de restrictions à chaque cas.
 */
type LayerDocument = {
  readonly id: string;
  readonly source?: string;
  readonly filter?: unknown;
  readonly layout?: Record<string, unknown>;
  readonly paint?: Record<string, unknown>;
};

const layers = fleetLayerSpecs() as unknown as readonly LayerDocument[];
const layerOf = (id: string): LayerDocument | undefined => layers.find((layer) => layer.id === id);

describe('source de flotte', () => {
  it('compte les véhicules de chaque statut dans un amas', () => {
    // Sans ces accumulateurs, un amas ne connaîtrait que son effectif — et
    // c'est sa composition qui décide de sa couleur.
    const properties = fleetSourceSpec().clusterProperties ?? {};

    for (const status of VEHICLE_STATUSES) {
      expect(properties).toHaveProperty(`n_${status.toLowerCase()}`);
    }
  });

  it('cesse de regrouper avant le zoom maximal de la source', () => {
    const source = fleetSourceSpec();
    // Sinon MapLibre laisse des amas figés à fort zoom, faute de recalculer
    // les grappes à l'approche.
    expect(source.clusterMaxZoom).toBeLessThan(source.maxzoom ?? 0);
  });
});

describe('couches de flotte', () => {
  it('déclare les cinq couches attendues sur la source de flotte', () => {
    expect(layers.map((layer) => layer.id)).toEqual([
      FLEET_LAYERS.clusters,
      FLEET_LAYERS.clusterCount,
      FLEET_LAYERS.pulse,
      FLEET_LAYERS.selection,
      FLEET_LAYERS.vehicles,
    ]);

    for (const layer of layers) {
      expect(layer).toHaveProperty('source', FLEET_SOURCE);
    }
  });

  it('dessine les véhicules par-dessus les amas', () => {
    // À la frontière d'un regroupement, un marqueur isolé ne doit pas se
    // retrouver caché sous un disque.
    const order = layers.map((layer) => layer.id);
    expect(order.indexOf(FLEET_LAYERS.vehicles)).toBeGreaterThan(
      order.indexOf(FLEET_LAYERS.clusters),
    );
  });

  it('sépare strictement les amas des véhicules isolés', () => {
    // Sans filtres complémentaires, un amas serait dessiné deux fois, ou un
    // véhicule pas du tout.
    expect(layerOf(FLEET_LAYERS.clusters)?.filter).toEqual(['has', 'point_count']);
    expect(layerOf(FLEET_LAYERS.vehicles)?.filter).toEqual(['!', ['has', 'point_count']]);
  });

  it('colore un amas selon le pire statut qu’il contient', () => {
    const expression: unknown = layerOf(FLEET_LAYERS.clusters)?.paint?.['circle-color'];
    expect(Array.isArray(expression)).toBe(true);

    const flat = JSON.stringify(expression);
    const first = STATUS_PRIORITY[0] ?? 'PERDU';

    // Le premier test porté par l'expression est celui du statut le plus
    // grave : `case` s'arrête au premier vrai.
    expect(flat.indexOf(`n_${first.toLowerCase()}`)).toBeGreaterThan(-1);
    expect(flat.indexOf(STATUS_COLORS[first])).toBeLessThan(
      flat.indexOf(STATUS_COLORS[STATUS_PRIORITY[1] ?? 'RETARD']),
    );
  });

  it('oriente les marqueurs sur le nord vrai, pas sur l’écran', () => {
    const layout = layerOf(FLEET_LAYERS.vehicles)?.layout ?? {};

    // Aligné sur la fenêtre, un marqueur pointerait toujours vers le haut de
    // l'écran et afficherait un cap faux dès que la carte pivote.
    expect(layout['icon-rotation-alignment']).toBe('map');
    expect(layout['icon-rotate']).toEqual(['get', 'headingDeg']);
  });

  it('ne masque jamais un véhicule, mais peut masquer son libellé', () => {
    const layout = layerOf(FLEET_LAYERS.vehicles)?.layout ?? {};

    expect(layout['icon-allow-overlap']).toBe(true);
    expect(layout['text-optional']).toBe(true);
  });

  it('ne réclame que la seule police disponible hors ligne', () => {
    // Un `text-font` demandant « Noto Sans Bold » afficherait des libellés
    // vides, avec pour seul signe un 404 dans la console (note de la phase 6).
    const fonts = layers.flatMap((layer) => {
      const declared: unknown = layer.layout?.['text-font'];
      return Array.isArray(declared) ? (declared as unknown[]) : [];
    });

    expect(fonts.length).toBeGreaterThan(0);
    expect(new Set(fonts)).toEqual(new Set(['Noto Sans Regular']));
  });

  it('n’émet aucune URL absolue', () => {
    // Le poste fonctionne sans Internet : même règle que
    // `tools/tiles/tests/offline.test.ts`.
    expect(JSON.stringify(layers)).not.toMatch(/https?:\/\//);
  });
});

describe('anneau de sélection', () => {
  it('ne désigne personne au repos', () => {
    // `vehicleId` est un UUID : la chaîne vide n'en sera jamais un.
    expect(selectionFilter(null)).toEqual(NO_SELECTION);
    expect(NO_SELECTION).toEqual(['==', ['get', 'vehicleId'], '']);
  });

  it('isole le véhicule désigné par son identifiant, pas par son rang', () => {
    // Les identifiants de traits sont des index d'instantané, qui changent
    // d'une réponse à l'autre ; `vehicleId`, non.
    expect(selectionFilter('v-1')).toEqual(['==', ['get', 'vehicleId'], 'v-1']);
  });

  it('se glisse entre les amas et les véhicules', () => {
    // Sous le marqueur, qu'il ne doit pas masquer ; au-dessus des amas, sans
    // quoi l'anneau disparaîtrait sous un disque à la frontière d'un
    // regroupement.
    const order = layers.map((layer) => layer.id);
    expect(order.indexOf(FLEET_LAYERS.selection)).toBeGreaterThan(
      order.indexOf(FLEET_LAYERS.clusters),
    );
    expect(order.indexOf(FLEET_LAYERS.selection)).toBeLessThan(
      order.indexOf(FLEET_LAYERS.vehicles),
    );
  });

  it('ne porte aucune couleur de statut', () => {
    // Un anneau vert ou ambre se lirait comme un état du véhicule ; celui-ci
    // dit seulement que c'est celui qu'on regarde.
    const paint = layerOf(FLEET_LAYERS.selection)?.paint ?? {};
    const colors = Object.values(STATUS_COLORS);
    expect(colors).not.toContain(paint['circle-stroke-color']);
  });
});

describe('halo du véhicule perdu', () => {
  it('ne bat que sur les véhicules, jamais sur les amas', () => {
    // Un amas de douze véhicules dont un a décroché ne doit pas pulser en
    // entier : c'est le marqueur qu'on cherche, pas la grappe.
    const halo = layers.find((layer) => layer.id === FLEET_LAYERS.pulse);

    expect(halo?.filter).toEqual([
      'all',
      ['!', ['has', 'point_count']],
      ['==', ['get', 'status'], 'PERDU'],
    ]);
  });

  it('passe sous l’anneau de sélection et sous le marqueur', () => {
    const ids = layers.map((layer) => layer.id);

    expect(ids.indexOf(FLEET_LAYERS.pulse)).toBeLessThan(ids.indexOf(FLEET_LAYERS.selection));
    expect(ids.indexOf(FLEET_LAYERS.pulse)).toBeLessThan(ids.indexOf(FLEET_LAYERS.vehicles));
  });

  it('part du marqueur et s’éteint avant la fin du cycle', () => {
    const start = pulseAt(0);
    const middle = pulseAt(PULSE.periodMs / 2);
    const end = pulseAt(PULSE.periodMs * 0.999);

    expect(start.radius).toBe(PULSE.minRadius);
    expect(start.opacity).toBe(1);

    // Le rayon croît, l'opacité décroît : c'est ce qui fait lire une onde
    // plutôt qu'un cercle qui grossit.
    expect(middle.radius).toBeGreaterThan(start.radius);
    expect(middle.opacity).toBeLessThan(start.opacity);
    expect(end.opacity).toBeLessThan(0.01);
    expect(end.radius).toBeLessThanOrEqual(PULSE.maxRadius);
  });

  it('recommence à chaque cycle', () => {
    expect(pulseAt(PULSE.periodMs)).toEqual(pulseAt(0));
  });
});
