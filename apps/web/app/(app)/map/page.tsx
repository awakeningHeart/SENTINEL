'use client';

import type { GeofenceView } from '@sentinel/shared';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { AnnotationPanel } from '../../../components/annotations/annotation-panel';
import {
  AnnotationDraftSheet,
  AnnotationSheet,
} from '../../../components/annotations/annotation-sheet';
import { FleetPanel } from '../../../components/fleet/fleet-panel';
import { VehicleSheet } from '../../../components/fleet/vehicle-sheet';
import { FleetMap } from '../../../components/map/fleet-map';
import { MapLegend } from '../../../components/map/map-legend';
import { useApiClient } from '../../../components/session-provider';
import { Alert } from '../../../components/ui/alert';
import { Button } from '../../../components/ui/button';
import { Card } from '../../../components/ui/card';
import { ZoneDraftSheet } from '../../../components/zones/zone-draft-sheet';
import { ZonePanel } from '../../../components/zones/zone-panel';
import { ZoneSheet } from '../../../components/zones/zone-sheet';
import {
  ANNOTATIONS_REFRESH_MS,
  annotationKeys,
  fetchAnnotations,
} from '../../../lib/api/annotations';
import { fetchFleetSnapshot, fleetKeys } from '../../../lib/api/fleet';
import { fetchGeofences, geofenceKeys } from '../../../lib/api/geofences';
import { cn } from '../../../lib/cn';
import { useFleetUi } from '../../../lib/fleet/store';
import { movePoint } from '../../../lib/annotations/sketch';
import { useAnnotationUi } from '../../../lib/annotations/store';
import { moveVertex } from '../../../lib/geofences/sketch';
import { useZoneUi } from '../../../lib/geofences/store';
import type { Bounds, LngLat } from '../../../lib/geofences/geometry';
import { formatAge } from '../../../lib/format';
import { useElapsed } from '../../../lib/hooks/use-elapsed';
import { fleetToFeatures, withoutPosition } from '../../../lib/map/geojson';
import type { FleetFeatureCollection } from '../../../lib/map/geojson';
import {
  NO_ANNOTATIONS,
  annotationSketchToFeatures,
  annotationsToFeatures,
} from '../../../lib/map/annotations';
import { NO_ZONES, sketchToFeatures, zoneBounds, zonesToFeatures } from '../../../lib/map/zones';

/**
 * Collection vide, partagée.
 *
 * Constante de module et non littéral reconstruit à chaque rendu : la carte
 * réagit au changement de référence de sa collection, et un objet neuf à
 * chaque passage la ferait recharger sans que rien n'ait bougé.
 */
const EMPTY: FleetFeatureCollection = { type: 'FeatureCollection', features: [] };

const PANEL_KEY = 'sentinel.flotte.replie';

/** Répertoire affiché à gauche. La carte, elle, montre tout en même temps. */
type Tab = 'flotte' | 'zones' | 'annotations';

const TAB_LABELS: Record<Tab, string> = {
  flotte: 'Flotte',
  zones: 'Zones',
  annotations: 'Notes',
};

/**
 * Vue carte (TASKS.md 7.3), panneau flotte (7.4), couche zones (7.7) et
 * annotations partagées (7.12).
 *
 * L'instantané de flotte est demandé une fois et **rien n'est réinterrogé** :
 * la fraîcheur vient du flux Socket.IO (tâche 7.6). Cela ne veut pas dire que
 * l'affichage se fige : les statuts vieillissent localement, sur la carte comme
 * dans la liste, **à partir du même `elapsed`** — deux horloges séparées
 * auraient suffi à ce qu'un marqueur ambre côtoie une ligne verte.
 *
 * Les zones, elles, ne vieillissent pas : un polygone n'a pas d'âge, et sa
 * liste n'est rechargée qu'après une écriture. Un tracé ne change que parce que
 * quelqu'un l'a changé.
 *
 * **Une seule chose à la fois dans le panneau de droite.** Véhicule, zone,
 * annotation, tracé en cours : tous s'y disputeraient la place. L'ordre est
 * celui de l'action la plus récente de l'opérateur — désigner une zone relâche
 * le véhicule, et réciproquement.
 *
 * **Un seul croquis à la fois, aussi.** La carte n'affiche qu'un tracé et ne
 * saurait pas à qui attribuer un clic s'il y en avait deux : ouvrir un outil de
 * zone abandonne le tracé d'annotation en cours, et réciproquement. C'est la
 * page qui l'impose, parce qu'elle est seule à voir les deux magasins.
 */
export default function MapPage() {
  const client = useApiClient();

  const snapshot = useQuery({
    queryKey: fleetKeys.snapshot(),
    queryFn: ({ signal }) => fetchFleetSnapshot(client, signal),
  });

  const zonesQuery = useQuery({
    queryKey: geofenceKeys.list(),
    queryFn: ({ signal }) => fetchGeofences(client, signal),
  });

  const elapsed = useElapsed(snapshot.dataUpdatedAt);

  const selectedId = useFleetUi((state) => state.selectedId);
  const origin = useFleetUi((state) => state.origin);
  const select = useFleetUi((state) => state.select);

  const zoneVisible = useZoneUi((state) => state.visible);
  const zoneSelectedId = useZoneUi((state) => state.selectedId);
  const sketch = useZoneUi((state) => state.sketch);
  const zoneSelect = useZoneUi((state) => state.select);
  const zonePoint = useZoneUi((state) => state.point);
  const zoneMoveVertex = useZoneUi((state) => state.moveVertex);
  const zoneInsertVertex = useZoneUi((state) => state.insertVertex);
  const zoneRemoveVertex = useZoneUi((state) => state.removeVertex);

  const annotationsQuery = useQuery({
    queryKey: annotationKeys.list(),
    queryFn: ({ signal }) => fetchAnnotations(client, signal),
    // La relève assumée : PRD.md §2 F6 veut la même image sur tous les postes,
    // et aucun événement temps réel ne porte les annotations (note de la
    // phase 4). Voir `lib/api/annotations.ts`.
    refetchInterval: ANNOTATIONS_REFRESH_MS,
  });

  const noteVisible = useAnnotationUi((state) => state.visible);
  const noteSelectedId = useAnnotationUi((state) => state.selectedId);
  const noteSketch = useAnnotationUi((state) => state.sketch);
  const noteSelect = useAnnotationUi((state) => state.select);
  const notePoint = useAnnotationUi((state) => state.point);
  const noteMovePoint = useAnnotationUi((state) => state.movePoint);
  const noteRemovePoint = useAnnotationUi((state) => state.removePoint);

  const [tab, setTab] = useState<Tab>('flotte');
  const [collapsed, setCollapsed] = useState(false);
  /** Emprise à rejoindre : renseignée par la liste, jamais par un clic carte. */
  const [zoneFocus, setZoneFocus] = useState<Bounds | null>(null);

  useEffect(() => {
    try {
      setCollapsed(window.localStorage.getItem(PANEL_KEY) === '1');
    } catch {
      /* stockage indisponible : le panneau reste déplié */
    }
  }, []);

  const toggle = useCallback(() => {
    setCollapsed((current) => {
      const next = !current;
      try {
        window.localStorage.setItem(PANEL_KEY, next ? '1' : '0');
      } catch {
        /* voir ci-dessus */
      }
      return next;
    });
  }, []);

  useEffect(() => {
    // Désigner un véhicule relâche la zone et l'annotation : le panneau de
    // droite ne montre qu'un sujet, et l'appel est sans effet quand il n'y en a
    // pas. Un tracé en cours, lui, n'est pas interrompu — les magasins refusent
    // de le perdre.
    if (selectedId === null) return;

    useZoneUi.getState().select(null);
    useAnnotationUi.getState().select(null);
  }, [selectedId]);

  useEffect(() => {
    /*
     * Un seul croquis à la fois, et c'est la page qui l'impose.
     *
     * La carte n'affiche qu'un tracé et ne saurait pas à qui attribuer un clic
     * s'il y en avait deux. Ouvrir un outil de zone abandonne donc le tracé
     * d'annotation en cours, et réciproquement — plutôt que de laisser un
     * croquis invisible continuer à vivre et resurgir plus tard.
     */
    if (sketch !== null) useAnnotationUi.getState().cancel();
  }, [sketch]);

  useEffect(() => {
    if (noteSketch !== null) useZoneUi.getState().cancel();
  }, [noteSketch]);

  const collection = useMemo(
    () => (snapshot.data ? fleetToFeatures(snapshot.data, elapsed) : EMPTY),
    [snapshot.data, elapsed],
  );

  const unplaced = useMemo(
    () => (snapshot.data ? withoutPosition(snapshot.data) : []),
    [snapshot.data],
  );

  const selected = useMemo(
    () => snapshot.data?.vehicles.find((vehicle) => vehicle.vehicleId === selectedId) ?? null,
    [snapshot.data, selectedId],
  );

  const zones = useMemo(() => zonesQuery.data ?? [], [zonesQuery.data]);

  /*
   * Couche éteinte = collection vide, plutôt que des couches masquées.
   *
   * Une visibilité posée sur cinq couches devrait être remise à jour à chaque
   * ajout de couche, et il suffirait d'en oublier une pour qu'un contour
   * survive à l'extinction. La source vide, elle, ne peut rien laisser
   * derrière.
   */
  const zoneCollection = useMemo(
    () => (zoneVisible ? zonesToFeatures(zones) : NO_ZONES),
    [zones, zoneVisible],
  );

  const selectedZone = useMemo(
    () => zones.find((zone) => zone.id === zoneSelectedId) ?? null,
    [zones, zoneSelectedId],
  );

  const notes = useMemo(() => annotationsQuery.data ?? [], [annotationsQuery.data]);

  const noteCollection = useMemo(
    () => (noteVisible ? annotationsToFeatures(notes) : NO_ANNOTATIONS),
    [notes, noteVisible],
  );

  const selectedNote = useMemo(
    () => notes.find((note) => note.id === noteSelectedId) ?? null,
    [notes, noteSelectedId],
  );

  const onMapSelect = useCallback(
    (vehicleId: string) => {
      select(vehicleId, 'carte');
    },
    [select],
  );

  /**
   * Désigne une zone. `fly` seulement depuis la liste : cliquer une surface ne
   * doit pas faire sauter la vue sous le curseur, comme pour les véhicules.
   */
  const showZone = useCallback(
    (zone: GeofenceView, fly: boolean) => {
      const state = useZoneUi.getState();
      if (state.sketch !== null) return;

      const closing = state.selectedId === zone.id;
      zoneSelect(zone.id);
      setZoneFocus(closing || !fly ? null : zoneBounds(zone));

      // Une seule chose à la fois dans le panneau de droite.
      if (!closing) select(null, 'liste');
    },
    [zoneSelect, select],
  );

  const onZoneMapSelect = useCallback(
    (geofenceId: string) => {
      const zone = zones.find((candidate) => candidate.id === geofenceId);
      if (zone !== undefined) showZone(zone, false);
    },
    [zones, showZone],
  );

  const onZonePick = useCallback(
    (zone: GeofenceView) => {
      showZone(zone, true);
    },
    [showZone],
  );

  const onNoteSelect = useCallback(
    (annotationId: string) => {
      const state = useAnnotationUi.getState();
      if (state.sketch !== null) return;

      const closing = state.selectedId === annotationId;
      noteSelect(annotationId);

      // Une seule chose à la fois dans le panneau de droite.
      if (!closing) {
        select(null, 'liste');
        useZoneUi.getState().select(null);
      }
    },
    [noteSelect, select],
  );

  /**
   * Le croquis courant, quel qu'il soit.
   *
   * La zone d'abord : les deux ne peuvent pas coexister (un effet plus haut s'en
   * assure), et l'ordre ne fait que trancher l'instant où les deux magasins se
   * croisent. C'est ici que la page dit à la carte **comment dessiner** ce
   * qu'elle ne connaît pas — en lui passant une fonction de rendu, à laquelle
   * elle donnera la position du pointeur et le sommet saisi.
   */
  const activeSketch = useMemo(() => {
    if (sketch !== null) {
      return {
        render: (cursor: LngLat | null, dragging: number | null) =>
          sketchToFeatures(
            dragging !== null && cursor !== null ? moveVertex(sketch, dragging, cursor) : sketch,
            cursor,
          ),
        onPoint: zonePoint,
        onVertexMove: zoneMoveVertex,
        onVertexInsert: zoneInsertVertex,
        onVertexRemove: zoneRemoveVertex,
      };
    }

    if (noteSketch !== null) {
      return {
        render: (cursor: LngLat | null, dragging: number | null) =>
          annotationSketchToFeatures(
            dragging !== null && cursor !== null
              ? movePoint(noteSketch, dragging, cursor)
              : noteSketch,
            cursor,
          ),
        onPoint: notePoint,
        onVertexMove: noteMovePoint,
        // Une annotation ne se densifie pas par poignée de milieu : ses points
        // sont peu nombreux et se reprennent en défaisant. La carte n'affiche
        // d'ailleurs ces poignées que pour une enveloppe reprise.
        onVertexInsert: () => undefined,
        onVertexRemove: noteRemovePoint,
      };
    }

    return null;
  }, [
    sketch,
    noteSketch,
    zonePoint,
    zoneMoveVertex,
    zoneInsertVertex,
    zoneRemoveVertex,
    notePoint,
    noteMovePoint,
    noteRemovePoint,
  ]);

  return (
    <Card className="h-full flex-row">
      <aside
        // Périphérique et repliable : la carte domine (PRD.md §5).
        className={cn(
          'flex min-h-0 shrink-0 flex-col overflow-hidden border-r border-line transition-[width]',
          collapsed ? 'w-0 border-r-0' : 'w-72',
        )}
        aria-hidden={collapsed}
        // `inert` en plus d'`aria-hidden` : replié, le panneau est censé être
        // l'équivalent au clavier de la carte — sans `inert`, ses boutons
        // restaient atteignables à la tabulation alors qu'invisibles (largeur
        // nulle), et le focus disparaissait de l'écran sans que rien ne le
        // signale.
        inert={collapsed}
      >
        {/* Des boutons à `aria-pressed` plutôt qu'un `tablist` : ce sont bien
            trois répertoires qu'on montre l'un ou l'autre, et un vrai jeu
            d'onglets demanderait une gestion de focus qui n'apporterait rien
            de plus ici. */}
        <div className="flex shrink-0 gap-1 border-b border-line p-1">
          {(['flotte', 'zones', 'annotations'] as const).map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => {
                setTab(value);
              }}
              aria-pressed={tab === value}
              className={cn(
                'flex-1 rounded px-2 py-1 text-xs transition-colors',
                tab === value
                  ? 'bg-accent-soft text-ink ring-1 ring-accent'
                  : 'text-ink-muted hover:bg-elevated hover:text-ink',
              )}
            >
              {TAB_LABELS[value]}
            </button>
          ))}
        </div>

        {tab === 'flotte' ? (
          <FleetPanel
            vehicles={snapshot.data?.vehicles ?? []}
            elapsedMs={elapsed}
            pending={snapshot.isPending}
            failed={snapshot.isError}
            onRetry={() => {
              void snapshot.refetch();
            }}
          />
        ) : tab === 'zones' ? (
          <ZonePanel
            zones={zones}
            pending={zonesQuery.isPending}
            failed={zonesQuery.isError}
            onRetry={() => {
              void zonesQuery.refetch();
            }}
            onPick={onZonePick}
          />
        ) : (
          <AnnotationPanel
            annotations={notes}
            pending={annotationsQuery.isPending}
            failed={annotationsQuery.isError}
            onRetry={() => {
              void annotationsQuery.refetch();
            }}
          />
        )}
      </aside>

      <div className="relative min-h-0 min-w-0 flex-1">
        <FleetMap
          collection={collection}
          selectedId={selectedId}
          // Ne suit que les désignations venues de la liste : cliquer un
          // marqueur ne doit pas faire sauter la vue sous le curseur.
          focusId={origin === 'liste' ? selectedId : null}
          onSelect={onMapSelect}
          zones={{
            collection: zoneCollection,
            selectedId: zoneSelectedId,
            focusBounds: zoneFocus,
            onSelect: onZoneMapSelect,
          }}
          annotations={{
            collection: noteCollection,
            selectedId: noteSelectedId,
            onSelect: onNoteSelect,
          }}
          sketch={activeSketch}
        />

        <MapLegend showZones={zoneVisible} />

        {/* Bandeau d'état, au-dessus de la carte : elle reste manipulable
            pendant qu'il s'affiche — une carte masquée par un message n'est
            plus une carte. */}
        <div className="pointer-events-none absolute left-3 top-3 flex max-w-md flex-col items-start gap-2">
          <Button
            size="sm"
            variant="secondary"
            onClick={toggle}
            aria-expanded={!collapsed}
            className="pointer-events-auto"
          >
            {collapsed ? 'Afficher le panneau' : 'Replier le panneau'}
          </Button>

          {/*
           * Une seule ligne d'état pour la vue, quel que soit le cas
           * (TASKS.md 7.14).
           *
           * L'explication et le bouton de reprise vivent dans le panneau, qui
           * porte la liste ; ici c'est un **état de la carte**, compact, qui
           * reste lisible même quand le panneau est replié — sans quoi une
           * flotte qui ne charge pas donnerait une carte vide sans un mot.
           */}
          <p className="glass rounded border border-line px-2 py-1 font-mono text-[11px]">
            {snapshot.isPending ? (
              <span className="text-ink-faint">chargement de la flotte…</span>
            ) : snapshot.isError ? (
              <span className="text-alert">flotte indisponible</span>
            ) : (
              <span className="text-ink-faint">
                {collection.features.length} sur la carte · relevé il y a {formatAge(elapsed)}
              </span>
            )}
          </p>

          {unplaced.length > 0 ? (
            <div className="pointer-events-auto">
              {/* Ni sur la carte ni oubliés : il n'y a pas de coordonnées où
                  les placer, et les poser au centre inventerait une position.
                  Le panneau, lui, les liste. */}
              <Alert tone="info">
                {unplaced.length === 1
                  ? '1 véhicule sans position connue, visible dans le panneau.'
                  : `${unplaced.length} véhicules sans position connue, visibles dans le panneau.`}
              </Alert>
            </div>
          ) : null}
        </div>
      </div>

      {/* Le panneau de droite ne s'ouvre que lorsqu'il y a quelque chose à
          montrer : sans sujet, la carte reprend toute la largeur (PRD.md §5).
          Le tracé en cours passe avant tout le reste — c'est le geste
          qu'on est en train de faire. */}
      {sketch !== null ||
      noteSketch !== null ||
      selectedZone !== null ||
      selectedNote !== null ||
      selected !== null ? (
        <aside className="flex min-h-0 w-72 shrink-0 flex-col border-l border-line">
          {sketch !== null ? (
            <ZoneDraftSheet sketch={sketch} edited={selectedZone} />
          ) : noteSketch !== null ? (
            <AnnotationDraftSheet sketch={noteSketch} />
          ) : selectedZone !== null ? (
            // `key` : changer de zone remonte la fiche, donc remet son
            // formulaire à l'état de la zone affichée.
            <ZoneSheet key={selectedZone.id} zone={selectedZone} />
          ) : selectedNote !== null ? (
            <AnnotationSheet key={selectedNote.id} annotation={selectedNote} />
          ) : selected !== null ? (
            <VehicleSheet
              vehicle={selected}
              elapsedMs={elapsed}
              onClose={() => {
                select(selected.vehicleId, 'liste');
              }}
            />
          ) : null}
        </aside>
      ) : null}
    </Card>
  );
}
