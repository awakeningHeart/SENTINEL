'use client';

import 'maplibre-gl/dist/maplibre-gl.css';

import { useEffect, useRef, useState } from 'react';
import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';

import type { Bounds, LngLat } from '../../lib/geofences/geometry';
import {
  ANNOTATION_LAYERS,
  ANNOTATION_SOURCE,
  annotationLayerSpecs,
  annotationSelectionFilter,
  annotationSourceSpec,
} from '../../lib/map/annotations';
import type { AnnotationFeatureCollection } from '../../lib/map/annotations';
import type { FleetFeatureCollection } from '../../lib/map/geojson';
import { fleetBounds } from '../../lib/map/geojson';
import { registerMarkers } from '../../lib/map/icons';
import {
  FLEET_LAYERS,
  FLEET_SOURCE,
  PULSE,
  fleetLayerSpecs,
  fleetSourceSpec,
  pulseAt,
  selectionFilter,
} from '../../lib/map/layers';
import { loadMapStyle } from '../../lib/map/style';
import {
  SKETCH_LAYERS,
  SKETCH_SOURCE,
  ZONE_LAYERS,
  ZONE_SOURCE,
  sketchLayerSpecs,
  sketchSourceSpec,
  zoneLayerSpecs,
  zoneSelectionFilter,
  zoneSourceSpec,
} from '../../lib/map/zone-layers';
import type { SketchFeatureCollection, ZoneFeatureCollection } from '../../lib/map/zones';

/**
 * Zoom minimal auquel on amène un véhicule désigné depuis la liste.
 *
 * Au-dessus du `clusterMaxZoom` de la source : sans cela, le véhicule vers
 * lequel on vient de voler resterait fondu dans un amas, et l'anneau de
 * sélection n'aurait rien à entourer.
 */
const FOCUS_ZOOM = 14;

/**
 * La couche zones, telle que la carte a besoin de la connaître (TASKS.md 7.7).
 *
 * Rassemblée en un seul objet plutôt qu'en huit propriétés : la carte n'a pas
 * huit sujets, elle en a deux — la flotte et les zones.
 *
 * Les rappels n'émettent que des **gestes géographiques** : « un point a été
 * cliqué ici », « le sommet 3 a été lâché là ». Ce qu'ils veulent dire — poser
 * un sommet, fixer un rayon, densifier un tracé — est décidé par le réducteur
 * de `lib/geofences/sketch.ts`, qui s'éprouve sans navigateur. MapLibre ne sait
 * pas qu'il existe des cercles.
 */
export type ZoneOverlay = {
  readonly collection: ZoneFeatureCollection;
  readonly selectedId: string | null;
  /** Emprise à rejoindre — renseignée seulement si la zone a été désignée dans la liste. */
  readonly focusBounds: Bounds | null;
  readonly onSelect: (geofenceId: string) => void;
};

/** La couche des annotations partagées (TASKS.md 7.12). */
export type AnnotationOverlay = {
  readonly collection: AnnotationFeatureCollection;
  readonly selectedId: string | null;
  readonly onSelect: (annotationId: string) => void;
};

/**
 * Le tracé en cours, **quel qu'il soit**.
 *
 * La carte n'affiche qu'un croquis à la fois et ne sait pas ce qu'il deviendra :
 * une zone de géorepérage ou une annotation partagée. Elle reçoit de quoi le
 * dessiner — `render`, appelée à chaque mouvement de souris avec la position du
 * pointeur — et de quoi transmettre les gestes. C'est la page qui sait de quel
 * dessin il s'agit, et qui garantit qu'un seul vit à la fois.
 *
 * Sans cette abstraction, chaque nouvelle chose dessinable aurait dupliqué les
 * couches du croquis, la boucle de saisie et les quatre rappels de gestes.
 */
export type SketchOverlay = {
  /**
   * Dessine le croquis à la position courante du pointeur.
   *
   * `dragging` est le rang du sommet saisi à la souris, s'il y en a un : la page
   * le replace alors sous le curseur **pour l'affichage seulement**. C'est ce
   * qui garde les soixante images par seconde d'une saisie hors de React — le
   * magasin, lui, n'apprend le déplacement qu'au lâcher.
   */
  readonly render: (cursor: LngLat | null, dragging: number | null) => SketchFeatureCollection;
  readonly onPoint: (at: LngLat) => void;
  readonly onVertexMove: (index: number, at: LngLat) => void;
  readonly onVertexInsert: (index: number, at: LngLat) => void;
  readonly onVertexRemove: (index: number) => void;
};

/** Verse un croquis dans sa source. Le curseur n'existe que le temps du rendu. */
function paintSketch(
  map: MapLibreMap,
  sketch: SketchOverlay | null,
  cursor: LngLat | null,
  dragging: number | null = null,
): void {
  map
    .getSource<GeoJSONSource>(SKETCH_SOURCE)
    ?.setData(
      sketch === null
        ? { type: 'FeatureCollection', features: [] }
        : sketch.render(cursor, dragging),
    );
}

/** Lit une propriété numérique d'un trait, sans faire confiance au sac non typé. */
function indexOf(properties: Record<string, unknown> | null | undefined): number | null {
  const index: unknown = properties?.['index'];

  return typeof index === 'number' ? index : null;
}

/**
 * Carte opérationnelle (TASKS.md 7.3, sélection synchronisée en 7.4, zones en 7.7).
 *
 * Le composant ne décide de rien : la mise en forme des marqueurs, des zones et
 * du tracé en cours est dans `lib/map/` et `lib/geofences/`, en fonctions pures
 * et éprouvées. Il ne fait que le travail impératif que MapLibre impose — créer
 * la carte, y verser des données, écouter des gestes, défaire à la sortie.
 *
 * MapLibre est chargé **dans l'effet**, pas à l'import : la bibliothèque touche
 * `window` et pèse près d'un mégaoctet. Un import statique la ferait entrer
 * dans le rendu serveur, où il n'y a pas de fenêtre, et dans le premier lot
 * envoyé au navigateur, où elle n'a rien à faire tant qu'on n'est pas sur la
 * carte.
 */
export function FleetMap({
  collection,
  selectedId,
  focusId,
  onSelect,
  zones,
  annotations,
  sketch,
}: {
  collection: FleetFeatureCollection;
  /** Véhicule entouré, d'où que vienne la désignation. */
  selectedId: string | null;
  /** Véhicule à rejoindre — renseigné seulement s'il a été désigné dans la liste. */
  focusId: string | null;
  onSelect: (vehicleId: string) => void;
  zones: ZoneOverlay;
  annotations: AnnotationOverlay;
  /** Tracé en cours, zone ou annotation. `null` quand on ne dessine pas. */
  sketch: SketchOverlay | null;
}) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<MapLibreMap | null>(null);
  const [ready, setReady] = useState(false);

  /** L'emprise n'est ajustée qu'une fois : après, la vue appartient à l'opérateur. */
  const framed = useRef(false);

  /**
   * Dernier `onSelect` connu, lu par le gestionnaire de clic.
   *
   * Le gestionnaire est posé une seule fois, à la création de la carte. Sans
   * cette indirection il faudrait recréer la carte — donc recharger le fond et
   * perdre la vue courante — chaque fois que le parent se rerend.
   */
  const notifySelect = useRef(onSelect);
  notifySelect.current = onSelect;

  /** Couche zones courante, lue par les gestionnaires pour la même raison. */
  const overlay = useRef(zones);
  overlay.current = zones;

  /** Couche des annotations, lue de même. */
  const notes = useRef(annotations);
  notes.current = annotations;

  /**
   * Tracé en cours, lu par tous les gestionnaires de gestes.
   *
   * C'est lui qui décide de tout : tant qu'il n'est pas nul, un clic pose un
   * point au lieu de désigner un objet. La carte n'a pas à savoir de quel dessin
   * il s'agit.
   */
  const drawing = useRef(sketch);
  drawing.current = sketch;

  /** Collection courante, lue par le recentrage sans le redéclencher. */
  const latest = useRef(collection);
  latest.current = collection;

  /**
   * Position du pointeur, tenue **hors de React**.
   *
   * Elle change soixante fois par seconde et ne concerne que le tracé en cours.
   * La porter dans le magasin ferait retracer le panneau et la fiche à chaque
   * mouvement de souris, pour une information dont aucun des deux n'a l'usage.
   */
  const cursor = useRef<LngLat | null>(null);

  /** Sommet saisi à la souris, s'il y en a un. */
  const drag = useRef<{ index: number } | null>(null);

  useEffect(() => {
    const element = container.current;
    if (element === null) return;

    let cancelled = false;
    let instance: MapLibreMap | null = null;

    /** Le curseur du dessin l'emporte sur celui du survol tant qu'on trace. */
    const setCursor = (value: string): void => {
      if (instance === null) return;
      instance.getCanvas().style.cursor = drawing.current === null ? value : 'crosshair';
    };

    void (async () => {
      const [maplibre, style] = await Promise.all([
        import('maplibre-gl').then((module) => module.default),
        loadMapStyle(),
      ]);
      // Le composant a pu être démonté pendant le chargement.
      if (cancelled) return;

      instance = new maplibre.Map({
        container: element,
        style,
        // Repli si le style ne porte pas de vue initiale ; il en porte une
        // (Niamey), et l'emprise de la flotte la remplacera dès la première
        // réponse.
        center: [2.11, 13.51],
        zoom: 11,
        // Le poste n'a pas d'accès Internet : aucune ressource ne doit être
        // tentée ailleurs que sur son origine.
        attributionControl: { compact: true },
      });

      instance.addControl(new maplibre.NavigationControl({ visualizePitch: true }), 'top-right');
      // En haut à droite avec le zoom, et non en bas à gauche : c'est là que
      // se pose la légende, et deux éléments superposés dans le même coin ne
      // se lisent ni l'un ni l'autre.
      instance.addControl(new maplibre.ScaleControl({ unit: 'metric' }), 'top-right');

      instance.on('load', () => {
        if (cancelled || instance === null) return;

        /*
         * L'ordre d'empilement est décidé ici, une fois : zones, flotte,
         * croquis. Un marqueur ne doit pas passer sous une surface — c'est lui
         * qu'on suit — et le tracé en cours doit rester saisissable au-dessus
         * de tout, faute de quoi un sommet posé sur un véhicule deviendrait
         * impossible à reprendre.
         */
        instance.addSource(ZONE_SOURCE, zoneSourceSpec());
        for (const layer of zoneLayerSpecs()) instance.addLayer(layer);

        // Les annotations commentent la situation : au-dessus des zones, qu'elles
        // ne doivent pas laisser les recouvrir, et sous les véhicules.
        instance.addSource(ANNOTATION_SOURCE, annotationSourceSpec());
        for (const layer of annotationLayerSpecs()) instance.addLayer(layer);

        registerMarkers(instance);
        instance.addSource(FLEET_SOURCE, fleetSourceSpec());
        for (const layer of fleetLayerSpecs()) instance.addLayer(layer);

        instance.addSource(SKETCH_SOURCE, sketchSourceSpec());
        for (const layer of sketchLayerSpecs()) instance.addLayer(layer);

        setReady(true);
      });

      // Un clic sur un amas l'ouvre plutôt que de ne rien faire : c'est le
      // seul geste par lequel on atteint les véhicules qu'il masque.
      instance.on('click', FLEET_LAYERS.clusters, (event) => {
        const feature = event.features?.[0];
        // `properties` est un sac non typé : l'annoter `unknown` force le
        // contrôle qui suit plutôt que de laisser passer un `any`.
        const clusterId: unknown = feature?.properties?.['cluster_id'];
        if (instance === null || typeof clusterId !== 'number') return;
        // Pendant un tracé, la carte ne change plus de sujet : le clic pose un
        // sommet, il ne déplie pas un regroupement sous le tracé en cours.
        if (drawing.current !== null) return;

        const source = instance.getSource<GeoJSONSource>(FLEET_SOURCE);
        void source?.getClusterExpansionZoom(clusterId).then((zoom) => {
          if (cancelled || feature?.geometry.type !== 'Point') return;
          instance?.easeTo({
            center: feature.geometry.coordinates as [number, number],
            zoom,
          });
        });
      });

      instance.on('click', FLEET_LAYERS.vehicles, (event) => {
        if (drawing.current !== null) return;

        const vehicleId: unknown = event.features?.[0]?.properties?.['vehicleId'];
        if (typeof vehicleId === 'string') notifySelect.current(vehicleId);
      });

      instance.on('click', ZONE_LAYERS.fill, (event) => {
        if (drawing.current !== null) return;

        const geofenceId: unknown = event.features?.[0]?.properties?.['geofenceId'];
        if (typeof geofenceId === 'string') overlay.current.onSelect(geofenceId);
      });

      // Trois couches pour un même objet : une annotation se vise par sa
      // surface, par son trait ou par son point selon ce qu'elle est.
      for (const layer of [
        ANNOTATION_LAYERS.fill,
        ANNOTATION_LAYERS.line,
        ANNOTATION_LAYERS.points,
      ]) {
        instance.on('click', layer, (event) => {
          if (drawing.current !== null) return;

          const annotationId: unknown = event.features?.[0]?.properties?.['annotationId'];
          if (typeof annotationId === 'string') notes.current.onSelect(annotationId);
        });
      }

      /*
       * Le clic « nu » de la carte : il ne vaut que pendant un tracé.
       *
       * Les poignées sont écartées explicitement. MapLibre déclenche les
       * gestionnaires de couche **et** celui de la carte pour un même clic :
       * sans ce filtre, reprendre un sommet ajouterait un point par-dessus, et
       * insérer un sommet en poserait deux.
       */
      instance.on('click', (event) => {
        if (instance === null || drawing.current === null) return;

        const handles = instance.queryRenderedFeatures(event.point, {
          layers: [SKETCH_LAYERS.vertices, SKETCH_LAYERS.midpoints],
        });
        if (handles.length > 0) return;

        drawing.current.onPoint([event.lngLat.lng, event.lngLat.lat]);
      });

      // Une poignée de milieu insère un sommet là où elle se trouve — pas où
      // le clic est tombé, à deux pixels près : le tracé n'a pas à se déformer
      // de la main qui le densifie.
      instance.on('click', SKETCH_LAYERS.midpoints, (event) => {
        const feature = event.features?.[0];
        const index = indexOf(feature?.properties);
        if (index === null || feature?.geometry.type !== 'Point') return;

        const [lon, lat] = feature.geometry.coordinates;
        if (typeof lon !== 'number' || typeof lat !== 'number') return;

        drawing.current?.onVertexInsert(index, [lon, lat]);
      });

      instance.on('mousedown', SKETCH_LAYERS.vertices, (event) => {
        const index = indexOf(event.features?.[0]?.properties);
        if (instance === null || index === null || drawing.current === null) return;

        // Alt + clic retire le sommet. Le geste est annoncé dans le panneau :
        // aucun bouton ne peut désigner un sommet parmi trente.
        if (event.originalEvent.altKey) {
          drawing.current.onVertexRemove(index);
          return;
        }

        // Sans cela, saisir un sommet déplacerait la carte sous lui.
        event.preventDefault();
        drag.current = { index };
        instance.getCanvas().style.cursor = 'grabbing';
      });

      instance.on('mousemove', (event) => {
        if (instance === null) return;

        const point: LngLat = [event.lngLat.lng, event.lngLat.lat];
        cursor.current = point;

        const held = drawing.current;
        if (held === null) return;

        /*
         * Pendant la saisie, le tracé est redessiné **localement**, sans passer
         * par le magasin : soixante rendus par seconde de la page entière pour
         * un sommet qui glisse seraient payés par tout le reste de l'interface.
         * Le magasin n'apprend le déplacement qu'au lâcher — c'est là qu'il
         * devient une modification.
         */
        paintSketch(instance, held, point, drag.current?.index ?? null);
      });

      instance.on('mouseup', (event) => {
        const saisi = drag.current;
        if (instance === null || saisi === null) return;

        drag.current = null;
        instance.getCanvas().style.cursor = 'crosshair';
        drawing.current?.onVertexMove(saisi.index, [event.lngLat.lng, event.lngLat.lat]);
      });

      for (const layer of [
        FLEET_LAYERS.clusters,
        FLEET_LAYERS.vehicles,
        ZONE_LAYERS.fill,
        ANNOTATION_LAYERS.points,
        ANNOTATION_LAYERS.line,
      ]) {
        instance.on('mouseenter', layer, () => {
          setCursor('pointer');
        });
        instance.on('mouseleave', layer, () => {
          setCursor('');
        });
      }

      for (const layer of [SKETCH_LAYERS.vertices, SKETCH_LAYERS.midpoints]) {
        instance.on('mouseenter', layer, () => {
          if (instance !== null) instance.getCanvas().style.cursor = 'grab';
        });
        instance.on('mouseleave', layer, () => {
          setCursor('');
        });
      }

      map.current = instance;
    })();

    return () => {
      cancelled = true;
      instance?.remove();
      map.current = null;
      setReady(false);
      framed.current = false;
    };
  }, []);

  /*
   * Battement du halo des véhicules perdus.
   *
   * Une boucle d'animation plutôt qu'une règle CSS : les marqueurs vivent dans
   * le canvas de la carte, où aucune feuille de style n'entre. Elle ne tourne
   * que si la carte porte au moins un véhicule perdu — sur une flotte saine,
   * rien ne s'anime et le processeur graphique reste au repos.
   *
   * `prefers-reduced-motion` la coupe et laisse le halo fixe : le signal
   * demeure, c'est le mouvement qui disparaît.
   */
  const lost = collection.features.some((feature) => feature.properties.status === 'PERDU');

  useEffect(() => {
    const instance = map.current;
    if (instance === null || !ready || !lost) return;

    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (still) {
      instance.setPaintProperty(FLEET_LAYERS.pulse, 'circle-radius', PULSE.maxRadius * 0.6);
      instance.setPaintProperty(FLEET_LAYERS.pulse, 'circle-stroke-opacity', 0.5);
      return;
    }

    let frame = 0;
    const started = performance.now();

    const step = (now: number): void => {
      const { radius, opacity } = pulseAt(now - started);

      instance.setPaintProperty(FLEET_LAYERS.pulse, 'circle-radius', radius);
      instance.setPaintProperty(FLEET_LAYERS.pulse, 'circle-stroke-opacity', opacity);

      frame = requestAnimationFrame(step);
    };

    frame = requestAnimationFrame(step);

    return () => {
      cancelAnimationFrame(frame);
      // Le halo est éteint en partant : la couche survit à l'effet, et un
      // anneau figé à mi-course resterait à l'écran après le dernier véhicule
      // perdu.
      //
      // On relit `map.current` plutôt que la fermeture `instance` : au
      // démontage, le nettoyage de l'effet de création de la carte s'exécute
      // avant celui-ci et a déjà détruit l'instance — `instance` pointerait
      // alors vers une carte retirée, et `setPaintProperty` y échouerait.
      if (map.current !== null) {
        map.current.setPaintProperty(FLEET_LAYERS.pulse, 'circle-stroke-opacity', 0);
      }
    };
  }, [ready, lost]);

  useEffect(() => {
    const instance = map.current;
    if (instance === null || !ready) return;

    const source = instance.getSource<GeoJSONSource>(FLEET_SOURCE);
    source?.setData(collection);

    if (framed.current) return;

    const bounds = fleetBounds(collection);
    if (bounds === null) return;

    framed.current = true;
    instance.fitBounds(bounds, {
      padding: 64,
      // Un seul véhicule donnerait une emprise ponctuelle, donc un zoom
      // maximal : la carte se retrouverait sur un toit, sans repère autour.
      maxZoom: 14,
      duration: 0,
    });
  }, [collection, ready]);

  useEffect(() => {
    const instance = map.current;
    if (instance === null || !ready) return;

    /*
     * Un filtre plutôt qu'un `feature-state`.
     *
     * Les identifiants de traits sont des index d'instantané, qui changent
     * d'une réponse à l'autre : un état attaché à l'index 3 suivrait la
     * troisième ligne de la prochaine réponse, pas le véhicule sélectionné.
     * Le filtre, lui, porte sur `vehicleId`, qui ne bouge pas.
     */
    instance.setFilter(FLEET_LAYERS.selection, selectionFilter(selectedId));
  }, [selectedId, ready]);

  useEffect(() => {
    const instance = map.current;
    if (instance === null || !ready || focusId === null) return;

    const feature = latest.current.features.find(
      (candidate) => candidate.properties.vehicleId === focusId,
    );

    // Rien à rejoindre pour un véhicule dont aucune trame n'est jamais
    // arrivée : sa ligne se surligne dans le panneau, la carte ne bouge pas.
    if (feature === undefined) return;

    instance.easeTo({
      center: feature.geometry.coordinates,
      // Jamais de dézoom : l'opérateur qui a resserré sa vue sur un secteur ne
      // doit pas la voir s'élargir parce qu'il a cliqué une ligne.
      zoom: Math.max(instance.getZoom(), FOCUS_ZOOM),
      duration: 600,
    });
  }, [focusId, ready]);

  useEffect(() => {
    const instance = map.current;
    if (instance === null || !ready) return;

    instance.getSource<GeoJSONSource>(ZONE_SOURCE)?.setData(zones.collection);
  }, [zones.collection, ready]);

  useEffect(() => {
    const instance = map.current;
    if (instance === null || !ready) return;

    instance.setFilter(ZONE_LAYERS.halo, zoneSelectionFilter(zones.selectedId));
  }, [zones.selectedId, ready]);

  useEffect(() => {
    const instance = map.current;
    if (instance === null || !ready) return;

    instance.getSource<GeoJSONSource>(ANNOTATION_SOURCE)?.setData(annotations.collection);
  }, [annotations.collection, ready]);

  useEffect(() => {
    const instance = map.current;
    if (instance === null || !ready) return;

    instance.setFilter(ANNOTATION_LAYERS.halo, annotationSelectionFilter(annotations.selectedId));
  }, [annotations.selectedId, ready]);

  useEffect(() => {
    const instance = map.current;
    if (instance === null || !ready) return;

    paintSketch(instance, sketch, cursor.current);

    const tracing = sketch !== null;
    instance.getCanvas().style.cursor = tracing ? 'crosshair' : '';

    /*
     * Le double-clic ne zoome plus pendant un tracé.
     *
     * Poser deux sommets voisins se fait vite, et voir la carte bondir d'un
     * niveau de zoom au milieu d'un contour fait perdre le tracé de vue. Le
     * second clic d'un double-clic est de toute façon ignoré par le réducteur,
     * qui refuse un sommet superposé au précédent.
     */
    if (tracing) instance.doubleClickZoom.disable();
    else instance.doubleClickZoom.enable();
  }, [sketch, ready]);

  useEffect(() => {
    const instance = map.current;
    const bounds = zones.focusBounds;
    if (instance === null || !ready || bounds === null) return;

    instance.fitBounds(bounds, {
      padding: 96,
      // Une zone de vingt mètres donnerait une emprise quasi ponctuelle : le
      // plafond garde des repères autour d'elle.
      maxZoom: 15,
      duration: 600,
    });
  }, [zones.focusBounds, ready]);

  return (
    <div
      ref={container}
      className="size-full"
      // La carte est une image : elle ne s'annonce pas d'elle-même, et le
      // panneau flotte en est l'équivalent atteignable au clavier.
      role="application"
      aria-label="Carte de la flotte"
    />
  );
}
