'use client';

import type { GeofenceView } from '@sentinel/shared';
import { create } from 'zustand';

import type { LngLat } from './geometry';
import {
  addPoint,
  insertVertex,
  moveVertex,
  removeVertex,
  setRadius,
  startCircle,
  startEdition,
  startPolygon,
  undo,
} from './sketch';
import type { Sketch } from './sketch';

/** Outils de création. L'édition, elle, part d'une zone existante. */
export type DrawTool = 'polygone' | 'cercle';

export type ZoneUiState = {
  /** Couche affichée sur la carte (PRD.md §2 F2 : « couches activables »). */
  readonly visible: boolean;
  readonly selectedId: string | null;
  /** Tracé en cours, création comme correction. `null` quand on ne dessine pas. */
  readonly sketch: Sketch | null;

  toggleVisible: () => void;
  select: (geofenceId: string | null) => void;
  draw: (tool: DrawTool) => void;
  edit: (zone: GeofenceView) => void;
  cancel: () => void;

  /** Un point cliqué sur la carte. Le réducteur décide de ce qu'il devient. */
  point: (at: LngLat) => void;
  moveVertex: (index: number, at: LngLat) => void;
  insertVertex: (index: number, at: LngLat) => void;
  removeVertex: (index: number) => void;
  /** Rayon d'un cercle en cours, saisi au clavier (`ZoneDraftSheet`). */
  setRadius: (radiusM: number) => void;
  undo: () => void;
};

/**
 * État d'interface de la couche zones (TASKS.md 7.7).
 *
 * Même partage des rôles qu'en flotte : TanStack Query détient les zones du
 * serveur, ce magasin ce que l'opérateur est en train d'en faire. Un tracé en
 * cours n'a pas à être jeté parce qu'une liste de zones vient d'être
 * revalidée — et il le serait s'il vivait dans le cache.
 *
 * Magasin de module, comme `useFleetUi` : la carte, le panneau et la fiche
 * lisent le même tracé sans se le passer de proche en proche. Le dessin est
 * fait de gestes qui partent de la carte et d'un formulaire qui est ailleurs ;
 * les faire transiter par la page les aurait couplés.
 *
 * **Le magasin ne connaît pas le réseau.** Enregistrer, c'est une mutation dans
 * la page ; ici on ne fait que tenir la forme. Un magasin qui saurait écrire
 * devrait aussi savoir quoi faire d'un 422, et le tracé fautif serait alors
 * réparti entre deux endroits.
 */
export const useZoneUi = create<ZoneUiState>()((set, get) => ({
  visible: true,
  selectedId: null,
  sketch: null,

  toggleVisible() {
    const hiding = get().visible;

    // Masquer la couche pendant un tracé reviendrait à dessiner à l'aveugle :
    // le croquis part avec elle.
    set(hiding ? { visible: false, sketch: null } : { visible: true });
  },

  select(geofenceId) {
    // Pendant un tracé, un clic sur une zone existante ne change pas de sujet :
    // il tomberait au milieu du dessin en cours, qui serait perdu.
    if (get().sketch !== null) return;

    set((state) => ({ selectedId: state.selectedId === geofenceId ? null : geofenceId }));
  },

  draw(tool) {
    set({
      sketch: tool === 'polygone' ? startPolygon() : startCircle(),
      // La zone désignée cède la place : le panneau de droite ne peut montrer
      // qu'une chose, et c'est le tracé en cours qui la demande.
      selectedId: null,
      visible: true,
    });
  },

  edit(zone) {
    set({ sketch: startEdition(zone), selectedId: zone.id, visible: true });
  },

  cancel() {
    set({ sketch: null });
  },

  point(at) {
    const { sketch } = get();
    if (sketch !== null) set({ sketch: addPoint(sketch, at) });
  },

  moveVertex(index, at) {
    const { sketch } = get();
    if (sketch !== null) set({ sketch: moveVertex(sketch, index, at) });
  },

  insertVertex(index, at) {
    const { sketch } = get();
    if (sketch !== null) set({ sketch: insertVertex(sketch, index, at) });
  },

  removeVertex(index) {
    const { sketch } = get();
    if (sketch !== null) set({ sketch: removeVertex(sketch, index) });
  },

  setRadius(radiusM) {
    const { sketch } = get();
    if (sketch !== null) set({ sketch: setRadius(sketch, radiusM) });
  },

  undo() {
    const { sketch } = get();
    if (sketch !== null) set({ sketch: undo(sketch) });
  },
}));
