import type { GeofenceView } from '@sentinel/shared';
import { beforeEach, describe, expect, it } from 'vitest';

import { useZoneUi } from '../lib/geofences/store';
import { verticesOf } from '../lib/geofences/sketch';

const ZONE: GeofenceView = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'Berge interdite',
  kind: 'INTERDITE',
  unitId: null,
  isActive: true,
  createdById: '00000000-0000-4000-8000-000000000002',
  createdAt: '2026-08-30T10:00:00.000Z',
  shape: {
    type: 'Polygon',
    coordinates: [
      [
        [2.1, 13.5],
        [2.2, 13.5],
        [2.2, 13.6],
        [2.1, 13.5],
      ],
    ],
  },
  areaM2: 12_345,
};

const state = () => useZoneUi.getState();

beforeEach(() => {
  useZoneUi.setState({ visible: true, selectedId: null, sketch: null });
});

describe('sélection', () => {
  it('bascule sur la même zone', () => {
    // Recliquer la ligne désignée relâche la carte sans avoir à viser le vide,
    // comme en flotte.
    state().select(ZONE.id);
    expect(state().selectedId).toBe(ZONE.id);

    state().select(ZONE.id);
    expect(state().selectedId).toBeNull();
  });

  it('reste sourde pendant un tracé', () => {
    // Un clic sur une zone existante tomberait au milieu du dessin en cours,
    // qui serait perdu.
    state().draw('polygone');
    state().select(ZONE.id);

    expect(state().selectedId).toBeNull();
    expect(state().sketch).not.toBeNull();
  });
});

describe('outils', () => {
  it('relâche la zone désignée en ouvrant un tracé', () => {
    // Le panneau de droite ne montre qu'une chose, et c'est le tracé qui la
    // demande.
    state().select(ZONE.id);
    state().draw('cercle');

    expect(state().selectedId).toBeNull();
    expect(state().sketch?.tool).toBe('cercle');
  });

  it('rallume la couche en ouvrant un tracé', () => {
    // Dessiner sur une couche éteinte serait dessiner à l'aveugle.
    useZoneUi.setState({ visible: false });
    state().draw('polygone');

    expect(state().visible).toBe(true);
  });

  it('reprend l’enveloppe d’une zone en édition', () => {
    state().edit(ZONE);

    expect(state().selectedId).toBe(ZONE.id);
    // Le sommet de fermeture est retiré : trois sommets, pas quatre.
    expect(verticesOf(state().sketch ?? { tool: 'polygone', vertices: [] })).toHaveLength(3);
  });
});

describe('visibilité', () => {
  it('abandonne le tracé en éteignant la couche', () => {
    // Le croquis part avec la couche : le laisser vivre, invisible, ferait
    // réapparaître un tracé oublié au rallumage.
    state().draw('polygone');
    state().toggleVisible();

    expect(state().visible).toBe(false);
    expect(state().sketch).toBeNull();
  });
});

describe('gestes de la carte', () => {
  it('ne fait rien hors d’un tracé', () => {
    // La carte émet des clics en permanence ; seul un tracé ouvert leur donne
    // un sens.
    state().point([2.1, 13.5]);
    state().moveVertex(0, [2.1, 13.5]);

    expect(state().sketch).toBeNull();
  });

  it('accumule les sommets puis les corrige', () => {
    state().draw('polygone');
    state().point([2.1, 13.5]);
    state().point([2.2, 13.5]);
    state().point([2.2, 13.6]);

    state().moveVertex(1, [2.3, 13.5]);
    state().insertVertex(0, [2.15, 13.5]);

    expect(verticesOf(state().sketch ?? { tool: 'polygone', vertices: [] })).toEqual([
      [2.1, 13.5],
      [2.15, 13.5],
      [2.3, 13.5],
      [2.2, 13.6],
    ]);

    state().removeVertex(1);
    expect(verticesOf(state().sketch ?? { tool: 'polygone', vertices: [] })).toHaveLength(3);
  });

  it('défait le dernier geste', () => {
    state().draw('polygone');
    state().point([2.1, 13.5]);
    state().undo();

    expect(verticesOf(state().sketch ?? { tool: 'polygone', vertices: [] })).toEqual([]);
  });
});
