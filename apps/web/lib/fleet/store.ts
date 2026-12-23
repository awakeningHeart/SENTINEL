'use client';

import type { VehicleStatus, VehicleType } from '@sentinel/shared';
import { create } from 'zustand';

import type { FleetFilters } from './filters';
import { NO_FILTERS, toggle } from './filters';

/**
 * D'où vient la sélection courante.
 *
 * La distinction porte un comportement, elle n'est pas décorative : une
 * sélection venue de la **liste** recentre la carte, une sélection venue de la
 * **carte** ne la recentre pas. Sans cela, cliquer un marqueur ferait sauter
 * la vue sous le curseur au moment même où l'opérateur vient de le viser.
 */
export type SelectionOrigin = 'liste' | 'carte';

export type FleetUiState = {
  readonly filters: FleetFilters;
  readonly selectedId: string | null;
  readonly origin: SelectionOrigin | null;

  setSearch: (value: string) => void;
  toggleStatus: (status: VehicleStatus) => void;
  toggleType: (type: VehicleType) => void;
  clearFilters: () => void;
  select: (vehicleId: string | null, origin: SelectionOrigin) => void;
};

/**
 * État d'interface du panneau flotte.
 *
 * Hors du cache de requêtes, et c'est le partage des rôles habituel : TanStack
 * Query détient les données du serveur, Zustand ce que l'opérateur a fait
 * d'elles. Un filtre ou une sélection n'ont pas à être invalidés parce qu'un
 * instantané est arrivé.
 *
 * Magasin de module, donc partagé par toute la fenêtre : la sélection et les
 * filtres survivent au passage de la carte au panneau flotte et retour. C'est
 * le comportement attendu — on ne refait pas sa recherche parce qu'on a changé
 * d'écran.
 */
export const useFleetUi = create<FleetUiState>()((set) => ({
  filters: NO_FILTERS,
  selectedId: null,
  origin: null,

  setSearch(value) {
    set((state) => ({ filters: { ...state.filters, search: value } }));
  },

  toggleStatus(status) {
    set((state) => ({
      filters: { ...state.filters, statuses: toggle(state.filters.statuses, status) },
    }));
  },

  toggleType(type) {
    set((state) => ({ filters: { ...state.filters, types: toggle(state.filters.types, type) } }));
  },

  clearFilters() {
    set({ filters: NO_FILTERS });
  },

  select(vehicleId, origin) {
    set((state) =>
      // Recliquer la même ligne désélectionne : c'est le seul geste par lequel
      // on relâche la carte sans avoir à viser le vide.
      state.selectedId === vehicleId
        ? { selectedId: null, origin: null }
        : { selectedId: vehicleId, origin },
    );
  },
}));
