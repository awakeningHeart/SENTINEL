'use client';

import { create } from 'zustand';

import type { ReplaySpeed } from './replay';
import { windowEndingNow, windowIssue } from './window';
import type { Window } from './window';

/** Ce qui a été effectivement demandé au serveur. */
export type Applied = {
  readonly vehicleId: string;
  readonly window: Window;
};

export type HistoryUiState = {
  /** Sélection en cours de saisie. */
  readonly vehicleId: string | null;
  readonly window: Window;
  /**
   * Sélection chargée, `null` tant qu'aucune ne l'a été.
   *
   * Séparée de la saisie **parce que chaque consultation est journalisée**
   * (`VIEW_HISTORY`) : interroger le serveur à chaque frappe dans un champ de
   * date remplirait le journal d'audit de consultations que personne n'a
   * voulues. La requête part d'un geste, une fois.
   */
  readonly applied: Applied | null;

  readonly playing: boolean;
  readonly speed: ReplaySpeed;
  /** Curseur temporel, en millisecondes. `null` tant qu'aucune trace n'est chargée. */
  readonly atMs: number | null;

  setVehicle: (vehicleId: string | null) => void;
  setWindow: (window: Window) => void;
  usePreset: (durationMs: number, now?: Date) => void;
  apply: () => void;

  play: () => void;
  pause: () => void;
  toggle: () => void;
  setSpeed: (speed: ReplaySpeed) => void;
  /** Déplacement demandé par l'opérateur : il met la lecture en pause. */
  seek: (atMs: number) => void;
  /** Avancement produit par la boucle de lecture : il ne touche pas à l'état. */
  advanceTo: (atMs: number) => void;
};

/**
 * État de l'écran d'historique (TASKS.md 7.10).
 *
 * Magasin de module comme les autres : la barre de sélection, la carte et les
 * commandes de rejeu sont trois composants qui regardent le même curseur. Le
 * faire descendre en propriétés depuis la page aurait mêlé la lecture — que
 * tout le monde fait — et l'écriture — que seules les commandes font.
 *
 * Il survit à la navigation : revenir sur l'historique retrouve la fenêtre
 * qu'on venait de consulter, et la trace est déjà dans le cache de requêtes.
 */
export const useHistoryUi = create<HistoryUiState>()((set, get) => ({
  vehicleId: null,
  window: windowEndingNow(60 * 60 * 1_000, new Date()),
  applied: null,

  playing: false,
  speed: 1,
  atMs: null,

  setVehicle(vehicleId) {
    set({ vehicleId });
  },

  setWindow(window) {
    set({ window });
  },

  usePreset(durationMs, now = new Date()) {
    set({ window: windowEndingNow(durationMs, now) });
  },

  apply() {
    const { vehicleId, window } = get();
    if (vehicleId === null || windowIssue(window) !== null) return;

    // Le rejeu repart de zéro : garder le curseur d'une fenêtre précédente le
    // placerait hors de la nouvelle trace, et le marqueur apparaîtrait à une
    // borne sans que rien n'explique pourquoi.
    set({ applied: { vehicleId, window }, playing: false, atMs: null });
  },

  play() {
    set({ playing: true });
  },

  pause() {
    set({ playing: false });
  },

  toggle() {
    set((state) => ({ playing: !state.playing }));
  },

  setSpeed(speed) {
    set({ speed });
  },

  seek(atMs) {
    // Déplacer le curseur à la main met la lecture en pause : c'est le geste de
    // quelqu'un qui cherche un instant précis, pas de quelqu'un qui regarde
    // défiler. Reprendre la lecture est un second geste, explicite.
    set({ atMs, playing: false });
  },

  advanceTo(atMs) {
    set({ atMs });
  },
}));
