'use client';

import type { RealtimeErrorCode, SyncStatus } from '@sentinel/shared';
import { create } from 'zustand';

/**
 * État du lien temps réel, tel que l'opérateur doit pouvoir le lire.
 *
 * Cinq états et non deux, pour la même raison qu'en session : « pas connecté »
 * recouvre des situations qui n'appellent pas la même conduite. `reconnexion`
 * dit que le poste essaie et que les données vont revenir ; `refuse` dit que
 * ce rôle n'aura jamais de temps réel et qu'il est inutile d'attendre.
 */
export type LinkStatus =
  /** Aucun lien demandé : session absente, ou rôle sans temps réel. */
  | 'inactif'
  /** Première tentative en cours. */
  | 'connexion'
  | 'connecte'
  /** Le lien est tombé, la boucle de reconnexion tourne. */
  | 'reconnexion'
  /** Le serveur a refusé définitivement — inutile de retenter. */
  | 'refuse';

export type RealtimeState = {
  readonly status: LinkStatus;
  /**
   * Instant du dernier message reçu, sur l'horloge du poste.
   *
   * C'est la mesure de fraîcheur qui compte pour l'indicateur : « connecté »
   * sans rien recevoir depuis dix minutes n'est pas la même chose que
   * « connecté et alimenté ». Un lien peut rester ouvert alors que la flotte
   * ne parle plus.
   */
  readonly lastEventAt: number | null;
  /** Issue du dernier rattrapage demandé après reconnexion. */
  readonly lastSync: SyncStatus | null;
  /** Motif du dernier refus, quand il y en a un. */
  readonly error: RealtimeErrorCode | null;

  setStatus: (status: LinkStatus, error?: RealtimeErrorCode | null) => void;
  noteEvent: (at?: number) => void;
  noteSync: (status: SyncStatus) => void;
  reset: () => void;
};

const INITIAL = {
  status: 'inactif' as LinkStatus,
  lastEventAt: null,
  lastSync: null,
  error: null,
};

/**
 * Magasin de module, comme celui du panneau flotte : l'indicateur vit dans
 * l'en-tête de l'application et le lien est établi ailleurs. Les faire
 * communiquer par le contexte aurait imposé d'entourer tout l'arbre pour une
 * donnée que trois pixels affichent.
 */
export const useRealtime = create<RealtimeState>()((set) => ({
  ...INITIAL,

  setStatus(status, error = null) {
    set({ status, error });
  },

  noteEvent(at = Date.now()) {
    set({ lastEventAt: at });
  },

  noteSync(status) {
    set({ lastSync: status });
  },

  reset() {
    set(INITIAL);
  },
}));
