// `SORTIE_DE_ZONE` et `ENTREE_ZONE_INTERDITE` — les deux franchissements
// (PRD.md §2 F5, TASKS.md 5.3).
//
// Un seul fichier pour les deux : elles partagent l'intégralité de leur
// mécanique et n'en diffèrent que par le sens de la comparaison. Les séparer
// aurait dupliqué l'hystérésis et la confirmation, c'est-à-dire précisément les
// deux endroits où une divergence serait invisible.
//
// ## Ce qui protège du bruit
//
// PRD.md §2 F5 exige deux garde-fous cumulés, et il en faut bien deux :
//
//   1. **Hystérésis de 200 m.** Un véhicule stationné sur la limite d'une zone
//      voit sa position osciller de quelques mètres à chaque trame — c'est le
//      bruit GPS normal, ±5 m en conditions correctes, davantage sous couvert.
//      Sans marge, il franchirait la frontière des dizaines de fois par heure.
//      La marge s'applique **des deux côtés** grâce à la distance signée : il
//      faut être à 200 m dehors pour « sortir », à 200 m dedans pour « entrer ».
//   2. **Confirmation sur deux positions consécutives.** La marge ne suffit pas :
//      une position aberrante — réflexion multitrajet, saut de constellation —
//      peut projeter un véhicule à plusieurs kilomètres le temps d'une trame.
//      Un point isolé au-delà de la marge ne décide donc de rien.
//
// ## Pourquoi une fenêtre plutôt qu'un compteur
//
// La confirmation aurait pu se tenir dans un compteur en mémoire, incrémenté à
// chaque trame hors zone. Ce compteur n'aurait survécu ni à un redémarrage de
// l'API, ni à une trame arrivée en retard — un lot différé
// remonte des points antérieurs à ce qui est déjà connu, et les compter comme
// « consécutifs » aurait confirmé une sortie sur des positions vieilles d'une
// demi-heure.
//
// La fenêtre est donc **relue en base à chaque évaluation**, ordonnée par
// `deviceTime` décroissant. Elle est vraie quel que soit l'ordre d'arrivée des
// trames, et le moteur peut redémarrer sans rien perdre.

import { DEFAULT_ZONE_CONFIRMATIONS, DEFAULT_ZONE_HYSTERESIS_M } from '../alerts';
import type {
  AlertDecision,
  Rule,
  RuleContext,
  TrackPoint,
  VehicleTrack,
  ZoneReading,
} from './types';

export type ZoneCrossingParams = { hysteresisM: number; confirmations: number };

export const ZONE_CROSSING_DEFAULTS: ZoneCrossingParams = {
  hysteresisM: DEFAULT_ZONE_HYSTERESIS_M,
  confirmations: DEFAULT_ZONE_CONFIRMATIONS,
};

/**
 * Les `confirmations` positions les plus récentes, ou `null` si la trace en
 * compte moins.
 *
 * `null` et non un tableau court : un véhicule qui vient d'entrer en service
 * n'a qu'une position, et se contenter de ce qu'on trouve reviendrait à ne pas
 * confirmer du tout — exactement pour le véhicule dont on sait le moins.
 */
function confirmationWindow(
  track: VehicleTrack,
  confirmations: number,
): readonly TrackPoint[] | null {
  if (track.recent.length < confirmations) return null;

  return track.recent.slice(0, confirmations);
}

/** Zones d'un type donné, telles que la position les voit. */
const zonesOfKind = (point: TrackPoint, kind: ZoneReading['kind']): readonly ZoneReading[] =>
  point.zones.filter((zone) => zone.kind === kind);

export const sortieDeZoneRule: Rule<ZoneCrossingParams> = {
  type: 'SORTIE_DE_ZONE',
  /**
   * `HAUTE` : quitter sa zone d'opérations est un écart au dispositif, à
   * traiter, mais qui n'est pas dangereux en soi — un véhicule peut avoir une
   * bonne raison de dérouter. `URGENTE` est gardée pour la zone interdite.
   */
  severity: 'HAUTE',
  trigger: 'position',

  onPosition(
    _ctx: RuleContext,
    track: VehicleTrack,
    params: ZoneCrossingParams,
  ): AlertDecision | null {
    if (!track.isActive) return null;

    const window = confirmationWindow(track, params.confirmations);
    if (window === null) return null;

    const [current] = window;
    if (current === undefined) return null;

    // Aucune zone autorisée applicable : rien à quitter. Le cas est courant —
    // le seed n'en donne qu'à une compagnie sur trois — et l'oublier ferait
    // sortir de zone tous les véhicules qui n'en ont pas.
    const allowed = zonesOfKind(current, 'AUTORISEE');
    if (allowed.length === 0) return null;

    // « Dehors » veut dire dehors de **toutes** les zones autorisées, et non
    // d'une seule : un véhicule qui passe d'une zone d'opérations à une autre
    // reste dans son dispositif. Tester zone par zone ouvrirait une alerte à
    // chaque passage de l'une à l'autre.
    const isOutside = (point: TrackPoint): boolean => {
      const zones = zonesOfKind(point, 'AUTORISEE');

      return zones.length > 0 && zones.every((zone) => zone.signedDistanceM < -params.hysteresisM);
    };

    if (!window.every(isOutside)) return null;

    // La zone la plus proche : c'est celle qu'il vient de quitter, et la seule
    // qu'il soit utile de nommer à l'opérateur.
    const nearest = zonesOfKind(current, 'AUTORISEE').reduce((closest, zone) =>
      zone.signedDistanceM > closest.signedDistanceM ? zone : closest,
    );

    const confirmedAt = window.at(-1);

    return {
      type: 'SORTIE_DE_ZONE',
      severity: 'HAUTE',
      // Datée du **premier** des points confirmants, non du dernier : c'est là
      // que le franchissement a eu lieu ; la confirmation ne fait que
      // l'établir.
      triggeredAt: (confirmedAt ?? current).fix.deviceTime,
      evidence: {
        callSign: track.callSign,
        geofenceId: nearest.geofenceId,
        geofenceName: nearest.name,
        // Positive et en mètres : « à 340 m hors de la zone » se lit, un
        // « -340 » demande de connaître la convention de signe.
        distanceOutsideM: Math.round(-nearest.signedDistanceM),
        hysteresisM: params.hysteresisM,
        confirmations: params.confirmations,
        lat: current.fix.lat,
        lon: current.fix.lon,
        speedKmh: current.fix.speedKmh,
      },
    };
  },
};

export const entreeZoneInterditeRule: Rule<ZoneCrossingParams> = {
  type: 'ENTREE_ZONE_INTERDITE',
  /**
   * `URGENTE`, la seule des six. Une zone est déclarée interdite parce qu'y
   * pénétrer expose l'équipage ou compromet une opération ; c'est le cas type
   * du bandeau sonore de PRD.md §2 F5, et le seul où la conduite à tenir est
   * d'appeler immédiatement le véhicule.
   */
  severity: 'URGENTE',
  trigger: 'position',

  onPosition(
    _ctx: RuleContext,
    track: VehicleTrack,
    params: ZoneCrossingParams,
  ): AlertDecision | null {
    if (!track.isActive) return null;

    const window = confirmationWindow(track, params.confirmations);
    if (window === null) return null;

    const [current] = window;
    if (current === undefined) return null;

    const breached = (point: TrackPoint, geofenceId: string): ZoneReading | undefined =>
      zonesOfKind(point, 'INTERDITE').find(
        (zone) => zone.geofenceId === geofenceId && zone.signedDistanceM > params.hysteresisM,
      );

    // La confirmation porte sur **la même zone** : deux zones interdites
    // mitoyennes, franchies l'une après l'autre, ne se confirment pas l'une
    // l'autre. Sans cette égalité d'identifiant, longer une frontière commune
    // déclencherait sans qu'aucune zone ait été réellement pénétrée.
    const entered = zonesOfKind(current, 'INTERDITE')
      .filter((zone) => zone.signedDistanceM > params.hysteresisM)
      .find((zone) => window.every((point) => breached(point, zone.geofenceId) !== undefined));

    if (entered === undefined) return null;

    const confirmedAt = window.at(-1);

    return {
      type: 'ENTREE_ZONE_INTERDITE',
      severity: 'URGENTE',
      triggeredAt: (confirmedAt ?? current).fix.deviceTime,
      evidence: {
        callSign: track.callSign,
        geofenceId: entered.geofenceId,
        geofenceName: entered.name,
        depthInsideM: Math.round(entered.signedDistanceM),
        hysteresisM: params.hysteresisM,
        confirmations: params.confirmations,
        lat: current.fix.lat,
        lon: current.fix.lon,
        speedKmh: current.fix.speedKmh,
      },
    };
  },
};
