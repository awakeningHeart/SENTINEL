'use client';

import { create } from 'zustand';

/**
 * Ce que l'écran de messagerie affiche à droite.
 *
 * Les diffusions sont une **destination à part entière**, pas un mode : elles
 * ont leur historique, qui n'appartient à aucun véhicule, et l'opérateur y
 * revient pour vérifier ce qui a été diffusé. En faire une case à cocher du
 * formulaire aurait rendu ce passé invisible.
 */
export type MessageSelection =
  { readonly kind: 'vehicule'; readonly vehicleId: string } | { readonly kind: 'diffusion' } | null;

export type MessageUiState = {
  readonly selection: MessageSelection;
  readonly search: string;

  selectVehicle: (vehicleId: string) => void;
  selectBroadcasts: () => void;
  setSearch: (value: string) => void;
};

/**
 * État d'interface de la messagerie (TASKS.md 7.9).
 *
 * Magasin de module, comme les autres : la colonne des fils et le fil lui-même
 * sont deux composants qui doivent s'accorder sans que la page leur passe des
 * rappels de proche en proche. Les messages, eux, vivent dans le cache de
 * requêtes — ce magasin ne tient que ce que l'opérateur regarde.
 */
export const useMessageUi = create<MessageUiState>()((set) => ({
  selection: null,
  search: '',

  selectVehicle(vehicleId) {
    set({ selection: { kind: 'vehicule', vehicleId } });
  },

  selectBroadcasts() {
    set({ selection: { kind: 'diffusion' } });
  },

  setSearch(value) {
    set({ search: value });
  },
}));
