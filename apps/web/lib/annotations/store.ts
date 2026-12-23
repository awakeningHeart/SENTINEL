'use client';

import type { AnnotationKind } from '@sentinel/shared';
import { create } from 'zustand';

import type { LngLat } from '../geofences/geometry';
import { addPoint, movePoint, removePoint, startSketch, undo } from './sketch';
import type { AnnotationSketch } from './sketch';

export type AnnotationUiState = {
  /** Couche affichée sur la carte (PRD.md §2 F2 : « couches activables »). */
  readonly visible: boolean;
  readonly selectedId: string | null;
  /** Tracé en cours, ou `null` quand on ne dessine pas. */
  readonly sketch: AnnotationSketch | null;

  toggleVisible: () => void;
  select: (annotationId: string | null) => void;
  draw: (kind: AnnotationKind) => void;
  cancel: () => void;

  point: (at: LngLat) => void;
  movePoint: (index: number, at: LngLat) => void;
  removePoint: (index: number) => void;
  undo: () => void;
};

/**
 * État d'interface des annotations (TASKS.md 7.12).
 *
 * Jumeau du magasin des zones, et volontairement séparé : les deux couches
 * s'allument et s'éteignent indépendamment, et l'une peut se dessiner pendant
 * que l'autre reste affichée. Les fondre aurait fait d'un croquis de zone et
 * d'un croquis d'annotation deux valeurs du même champ, avec un test de genre à
 * chaque geste.
 *
 * C'est la **page** qui garantit qu'un seul croquis vit à la fois : la carte n'en
 * affiche qu'un, et deux tracés simultanés se disputeraient les clics.
 */
export const useAnnotationUi = create<AnnotationUiState>()((set, get) => ({
  visible: true,
  selectedId: null,
  sketch: null,

  toggleVisible() {
    const hiding = get().visible;

    // Masquer la couche pendant un tracé reviendrait à dessiner à l'aveugle.
    set(hiding ? { visible: false, sketch: null } : { visible: true });
  },

  select(annotationId) {
    // Pendant un tracé, un clic sur une annotation existante ne change pas de
    // sujet : il tomberait au milieu du dessin en cours, qui serait perdu.
    if (get().sketch !== null) return;

    set((state) => ({ selectedId: state.selectedId === annotationId ? null : annotationId }));
  },

  draw(kind) {
    set({ sketch: startSketch(kind), selectedId: null, visible: true });
  },

  cancel() {
    set({ sketch: null });
  },

  point(at) {
    const { sketch } = get();
    if (sketch !== null) set({ sketch: addPoint(sketch, at) });
  },

  movePoint(index, at) {
    const { sketch } = get();
    if (sketch !== null) set({ sketch: movePoint(sketch, index, at) });
  },

  removePoint(index) {
    const { sketch } = get();
    if (sketch !== null) set({ sketch: removePoint(sketch, index) });
  },

  undo() {
    const { sketch } = get();
    if (sketch !== null) set({ sketch: undo(sketch) });
  },
}));
