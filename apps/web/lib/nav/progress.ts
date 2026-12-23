'use client';

import { create } from 'zustand';

export type NavProgressState = {
  readonly pending: boolean;
  start: () => void;
  finish: () => void;
};

/**
 * État de la barre de progression de navigation.
 *
 * Magasin de module, comme celui des alertes (`lib/alerts/store.ts`) : le
 * déclencheur (un clic sur un lien, n'importe où dans l'application) et
 * l'affichage (`RouteProgress`, monté une fois à la racine) sont deux
 * endroits distincts qui doivent partager le même état sans se le passer de
 * proche en proche.
 */
export const useNavProgress = create<NavProgressState>()((set) => ({
  pending: false,

  start() {
    set({ pending: true });
  },

  finish() {
    set({ pending: false });
  },
}));
