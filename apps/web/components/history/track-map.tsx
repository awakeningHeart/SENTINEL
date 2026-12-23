'use client';

import 'maplibre-gl/dist/maplibre-gl.css';

import type { PositionPoint } from '@sentinel/shared';
import { useEffect, useRef, useState } from 'react';
import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';

import type { Frame } from '../../lib/history/replay';
import { loadMapStyle } from '../../lib/map/style';
import {
  REPLAY_SOURCE,
  TRACK_SOURCE,
  frameToFeature,
  registerReplayMarker,
  replayLayerSpec,
  replaySourceSpec,
  trackBounds,
  trackLayerSpecs,
  trackSourceSpec,
  trackToFeatures,
} from '../../lib/map/track';

/**
 * Carte de l'historique (TASKS.md 7.10).
 *
 * Sa propre instance MapLibre, distincte de la carte opérationnelle : les deux
 * écrans ne montrent pas la même chose — une flotte à l'instant présent, une
 * trace passée —, ne se regardent pas en même temps, et partager une instance
 * aurait imposé de démonter les couches de l'une pour poser celles de l'autre à
 * chaque navigation.
 *
 * **L'image du rejeu passe par une propriété, et c'est possible parce que la
 * cadence est de dix images par seconde** (`REPLAY_TICK_MS`). C'est le curseur
 * temporel qui l'impose : il doit avancer sous les yeux de l'opérateur, donc
 * passer par React de toute façon. Le tracé du croquis de zones, lui, suit la
 * souris à soixante images par seconde et reste hors de React pour cette raison
 * précise — la comparaison vaut d'être faite, les deux choix sont opposés et
 * chacun est dicté par sa cadence.
 */
export function TrackMap({
  points,
  frame,
}: {
  points: readonly PositionPoint[];
  frame: Frame | null;
}) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<MapLibreMap | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const element = container.current;
    if (element === null) return;

    let cancelled = false;
    let instance: MapLibreMap | null = null;

    void (async () => {
      const [maplibre, style] = await Promise.all([
        import('maplibre-gl').then((module) => module.default),
        loadMapStyle(),
      ]);
      if (cancelled) return;

      instance = new maplibre.Map({
        container: element,
        style,
        center: [2.11, 13.51],
        zoom: 11,
        attributionControl: { compact: true },
      });

      instance.addControl(new maplibre.NavigationControl({ visualizePitch: true }), 'top-right');
      instance.addControl(new maplibre.ScaleControl({ unit: 'metric' }), 'bottom-left');

      instance.on('load', () => {
        if (cancelled || instance === null) return;

        registerReplayMarker(instance);

        instance.addSource(TRACK_SOURCE, trackSourceSpec());
        for (const layer of trackLayerSpecs()) instance.addLayer(layer);

        // Le marqueur par-dessus la trace : le laisser passer dessous le ferait
        // disparaître à chaque croisement de la trace avec elle-même.
        instance.addSource(REPLAY_SOURCE, replaySourceSpec());
        instance.addLayer(replayLayerSpec());

        setReady(true);
      });

      map.current = instance;
    })();

    return () => {
      cancelled = true;
      instance?.remove();
      map.current = null;
      setReady(false);
    };
  }, []);

  useEffect(() => {
    const instance = map.current;
    if (instance === null || !ready) return;

    instance.getSource<GeoJSONSource>(TRACK_SOURCE)?.setData(trackToFeatures(points));

    const bounds = trackBounds(points);
    if (bounds === null) return;

    /*
     * L'emprise est ajustée à **chaque** trace, contrairement à la carte
     * opérationnelle qui ne le fait qu'une fois.
     *
     * La différence tient à ce que l'écran fait : ici, charger une fenêtre est
     * un geste explicite dont le résultat est la trace — la montrer en entier
     * est la réponse à la demande. Là-bas, la vue appartient à l'opérateur qui
     * surveille un secteur, et la déplacer sous ses yeux serait une intrusion.
     */
    instance.fitBounds(bounds, {
      padding: 64,
      // Une trace immobile donnerait une emprise ponctuelle, donc un zoom
      // maximal : la carte se retrouverait sur un toit, sans repère autour.
      maxZoom: 15,
      duration: 0,
    });
  }, [points, ready]);

  useEffect(() => {
    const instance = map.current;
    if (instance === null || !ready) return;

    instance.getSource<GeoJSONSource>(REPLAY_SOURCE)?.setData(frameToFeature(frame));
  }, [frame, ready]);

  return (
    <div
      ref={container}
      className="size-full"
      // La carte est une image : elle ne s'annonce pas d'elle-même, et les
      // commandes de rejeu en sont l'équivalent atteignable au clavier.
      role="application"
      aria-label="Trace du véhicule"
    />
  );
}
