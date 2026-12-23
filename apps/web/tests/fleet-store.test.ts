import { beforeEach, describe, expect, it } from 'vitest';

import { NO_FILTERS } from '../lib/fleet/filters';
import { useFleetUi } from '../lib/fleet/store';

const state = () => useFleetUi.getState();

beforeEach(() => {
  useFleetUi.setState({ filters: NO_FILTERS, selectedId: null, origin: null });
});

describe('sélection', () => {
  it('retient le véhicule et d’où vient la désignation', () => {
    state().select('v-1', 'liste');

    expect(state().selectedId).toBe('v-1');
    // L'origine porte un comportement : la carte ne se recentre que sur une
    // désignation venue de la liste.
    expect(state().origin).toBe('liste');
  });

  it('remplace une sélection par une autre', () => {
    state().select('v-1', 'liste');
    state().select('v-2', 'carte');

    expect(state().selectedId).toBe('v-2');
    expect(state().origin).toBe('carte');
  });

  it('relâche la sélection quand on redésigne le même véhicule', () => {
    // Le seul geste par lequel on relâche la carte sans avoir à viser le vide.
    state().select('v-1', 'liste');
    state().select('v-1', 'liste');

    expect(state().selectedId).toBeNull();
    expect(state().origin).toBeNull();
  });

  it('relâche aussi depuis l’autre vue', () => {
    state().select('v-1', 'liste');
    state().select('v-1', 'carte');

    expect(state().selectedId).toBeNull();
  });
});

describe('filtres', () => {
  it('ajoute puis retire un statut', () => {
    state().toggleStatus('PERDU');
    expect(state().filters.statuses).toEqual(['PERDU']);

    state().toggleStatus('PERDU');
    expect(state().filters.statuses).toEqual([]);
  });

  it('cumule plusieurs statuts', () => {
    state().toggleStatus('PERDU');
    state().toggleStatus('RETARD');
    expect(state().filters.statuses).toEqual(['PERDU', 'RETARD']);
  });

  it('gère les types indépendamment des statuts', () => {
    state().toggleStatus('PERDU');
    state().toggleType('CITERNE');

    expect(state().filters.statuses).toEqual(['PERDU']);
    expect(state().filters.types).toEqual(['CITERNE']);
  });

  it('retient la recherche telle qu’elle est saisie', () => {
    // Sans normalisation ici : c'est `applyFilters` qui compare, et le champ
    // doit rendre exactement ce que l'opérateur a tapé.
    state().setSearch('  NIA ');
    expect(state().filters.search).toBe('  NIA ');
  });

  it('remet tous les filtres à zéro sans toucher à la sélection', () => {
    state().select('v-1', 'liste');
    state().setSearch('nia');
    state().toggleType('CITERNE');

    state().clearFilters();

    expect(state().filters).toEqual(NO_FILTERS);
    // « Tout afficher » élargit la liste ; il n'y a aucune raison que le
    // véhicule qu'on examinait cesse d'être désigné.
    expect(state().selectedId).toBe('v-1');
  });
});
