'use client';

import type { AlertStatus, AlertType, Severity } from '@sentinel/shared';
import { create } from 'zustand';

import type { ChimeState } from './chime';
import { ACTIVE_ONLY } from './filters';
import type { AlertFilters } from './filters';

/** Réglage du son, retenu d'une session à l'autre : c'est un choix de poste. */
const MUTE_KEY = 'sentinel.alertes.silence';

export type AlertUiState = {
  readonly filters: AlertFilters;
  /** L'opérateur a coupé le son. Le bandeau, lui, reste. */
  readonly muted: boolean;
  /** Ce que la dernière tentative de son a donné — notamment un refus du navigateur. */
  readonly sound: ChimeState;
  /**
   * Instant de l'alerte la plus récente au moment où le bandeau a été masqué.
   *
   * Une date et non un booléen : masquer vaut pour ce qu'on a vu, pas pour ce
   * qui viendra. Une alerte plus récente rouvre le bandeau — sans quoi un
   * « masquer » cliqué le matin éteindrait la surveillance pour la journée.
   */
  readonly hiddenThrough: string | null;

  setStatus: (status: AlertStatus | 'TOUTES') => void;
  setSeverity: (severity: Severity | null) => void;
  setType: (type: AlertType | null) => void;
  clearFilters: () => void;

  /** Relit le réglage de son dans le stockage local. Appelé au montage du bandeau. */
  restore: () => void;
  setMuted: (muted: boolean) => void;
  noteSound: (state: ChimeState) => void;
  hideBanner: (newestTriggeredAt: string | null) => void;
};

/**
 * État d'interface de la console d'alertes (TASKS.md 7.8).
 *
 * Magasin de module, comme ceux de la flotte et des zones : le bandeau vit dans
 * le cadre de l'application, la console dans une page, et le son est déclenché
 * par le pont temps réel — trois endroits qui doivent partager le même réglage
 * sans se le passer de proche en proche.
 *
 * Les **alertes** elles-mêmes n'y sont pas : elles viennent du serveur et vivent
 * dans le cache de requêtes. Ce magasin ne tient que ce que l'opérateur a
 * décidé — ses filtres, son silence, ce qu'il a masqué.
 */
export const useAlertUi = create<AlertUiState>()((set) => ({
  filters: ACTIVE_ONLY,
  muted: false,
  sound: 'inconnu',
  hiddenThrough: null,

  setStatus(status) {
    set((state) => ({ filters: { ...state.filters, status } }));
  },

  setSeverity(severity) {
    set((state) => ({
      // Recliquer la sévérité active la relâche : c'est le geste des pastilles
      // de filtre du panneau flotte, et il n'y a pas de raison qu'il diffère.
      filters: {
        ...state.filters,
        severity: state.filters.severity === severity ? null : severity,
      },
    }));
  },

  setType(type) {
    set((state) => ({
      filters: { ...state.filters, type: state.filters.type === type ? null : type },
    }));
  },

  clearFilters() {
    set({ filters: ACTIVE_ONLY });
  },

  restore() {
    try {
      set({ muted: window.localStorage.getItem(MUTE_KEY) === '1' });
    } catch {
      /* stockage indisponible : le son reste actif, qui est le réglage sûr */
    }
  },

  setMuted(muted) {
    try {
      window.localStorage.setItem(MUTE_KEY, muted ? '1' : '0');
    } catch {
      /* voir ci-dessus : le réglage vaut au moins pour cette session */
    }

    set({ muted });
  },

  noteSound(sound) {
    set({ sound });
  },

  hideBanner(newestTriggeredAt) {
    set({ hiddenThrough: newestTriggeredAt });
  },
}));
