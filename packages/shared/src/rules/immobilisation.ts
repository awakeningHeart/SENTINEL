// `IMMOBILISATION` — « vitesse < 3 km/h en continu », 30 min par défaut
// (PRD.md §2 F5).
//
// Règle **par absence** elle aussi, mais d'une autre absence : le véhicule émet,
// il ne bouge simplement pas. `onTick` pour la même raison que `PERTE_COMM` —
// aucune trame ne signale le franchissement des trente minutes, puisque la
// trame qui le franchit ressemble exactement à la précédente.
//
// **Le calcul de `stationarySince` n'est pas ici.** Déterminer depuis quand un
// véhicule n'a pas dépassé 3 km/h demande de remonter `positions` jusqu'à la
// dernière trame au-dessus du seuil : un balayage indexé, en SQL. La règle reçoit
// le résultat et se contente de le comparer au seuil — c'est la frontière que
// pose ARCHITECTURE.md §5, « aucun accès direct à la base dans la règle ».
//
// **Le seuil est celui des arrêts de l'historique** (`STOP_MAX_SPEED_KMH`, 3
// km/h) et non une constante propre. Deux valeurs auraient donné un véhicule
// « à l'arrêt » sur la fiche statistiques et « en mouvement » pour le moteur
// d'alertes, sur les mêmes données.

import { DEFAULT_IMMOBILISATION_MINUTES } from '../alerts';
import { STOP_MAX_SPEED_KMH } from '../history';
import type { AlertDecision, Rule, RuleContext, VehicleState } from './types';

export type ImmobilisationParams = { minutes: number };

export const IMMOBILISATION_DEFAULTS: ImmobilisationParams = {
  minutes: DEFAULT_IMMOBILISATION_MINUTES,
};

export const immobilisationRule: Rule<ImmobilisationParams> = {
  type: 'IMMOBILISATION',
  /**
   * `NORMALE` : un véhicule à l'arrêt est le plus souvent un véhicule en pause,
   * en attente ou en intervention. C'est une information de conduite
   * d'opération, pas un incident — la hausser ferait sonner la console à chaque
   * arrêt déjeuner et apprendrait aux opérateurs à ignorer le bandeau.
   */
  severity: 'NORMALE',
  trigger: 'tick',

  onTick(
    ctx: RuleContext,
    vehicle: VehicleState,
    params: ImmobilisationParams,
  ): AlertDecision | null {
    if (!vehicle.isActive) return null;

    const { lastFix, stationarySince } = vehicle;
    if (lastFix === null || stationarySince === null) return null;

    // La durée se mesure sur l'horloge du terminal, pas sur celle du serveur :
    // c'est une durée **vécue par le véhicule**. Un lot différé qui remonte
    // trente minutes d'immobilité doit ouvrir l'alerte à la lecture des points,
    // et non attendre trente minutes de plus après leur réception.
    const stillMs = lastFix.deviceTime.getTime() - stationarySince.getTime();
    const thresholdMs = params.minutes * 60_000;

    if (stillMs <= thresholdMs) return null;

    // Un véhicule silencieux depuis longtemps est un cas pour `PERTE_COMM`, pas
    // pour celle-ci : sans cette garde, une liaison coupée sur un véhicule
    // arrêté ouvrirait les deux alertes, dont une sur une immobilité qui n'est
    // plus observée mais seulement supposée.
    if (ctx.now.getTime() - lastFix.deviceTime.getTime() > thresholdMs) return null;

    return {
      type: 'IMMOBILISATION',
      severity: 'NORMALE',
      triggeredAt: stationarySince,
      evidence: {
        callSign: vehicle.callSign,
        stationarySince: stationarySince.toISOString(),
        stillMinutes: Math.floor(stillMs / 60_000),
        thresholdMinutes: params.minutes,
        speedThresholdKmh: STOP_MAX_SPEED_KMH,
        lat: lastFix.lat,
        lon: lastFix.lon,
      },
    };
  },
};
