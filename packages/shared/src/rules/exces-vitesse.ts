// `EXCES_VITESSE` — « vitesse au-dessus du seuil du type de véhicule »
// (PRD.md §2 F5, TASKS.md 5.4).
//
// **Le seuil vient du véhicule, la tolérance de la règle.** `maxSpeedKmh` est
// une colonne de `vehicles`, renseignée par type au seed (110 pour un léger, 70
// pour une citerne) : une citerne à 100 km/h est un incident, un véhicule léger
// à la même allure ne l'est pas. Un seuil unique rangé dans les paramètres de la
// règle aurait effacé cette distinction, qui est tout le sujet.
//
// La tolérance, elle, est commune : elle absorbe l'imprécision de la mesure —
// une vitesse Doppler GPS est donnée à quelques km/h près — et évite d'ouvrir
// une alerte pour un dépassement d'un kilomètre-heure en descente.
//
// **Une seule position suffit.** Contrairement aux franchissements de zone,
// aucune confirmation n'est demandée, et ce n'est pas un oubli : une vitesse
// n'a pas d'équivalent du bruit de position. Un point GPS aberrant fausse la
// position, pas la vitesse Doppler, qui est mesurée indépendamment. Exiger deux
// points ferait de surcroît manquer les pointes brèves, qui sont exactement
// celles qu'on veut voir.

import type { AlertDecision, Rule, RuleContext, VehicleTrack } from './types';

export type ExcesVitesseParams = { toleranceKmh: number };

/** Aligné sur le défaut de `ALERT_RULE_PARAMS.EXCES_VITESSE`. */
export const EXCES_VITESSE_DEFAULTS: ExcesVitesseParams = { toleranceKmh: 5 };

/**
 * Dépassement au-delà duquel la sévérité monte, en km/h au-dessus du seuil
 * toléré. Trente kilomètres-heure de trop ne se traitent pas comme cinq.
 */
export const SPEEDING_SEVERE_MARGIN_KMH = 30;

export const excesVitesseRule: Rule<ExcesVitesseParams> = {
  type: 'EXCES_VITESSE',
  /**
   * `NORMALE` : un excès de vitesse relève de la conduite et de la sécurité
   * routière, pas de la situation tactique. Il doit être vu et tracé, non
   * interrompre la veille.
   */
  severity: 'NORMALE',
  trigger: 'position',

  onPosition(
    _ctx: RuleContext,
    track: VehicleTrack,
    params: ExcesVitesseParams,
  ): AlertDecision | null {
    if (!track.isActive) return null;

    const current = track.recent[0];
    if (current === undefined) return null;

    const { speedKmh } = current.fix;

    // Une trame sans vitesse n'est pas une trame à vitesse nulle : certains
    // terminaux n'émettent la vitesse Doppler qu'au-dessus d'un seuil de
    // mouvement. La traiter comme zéro serait inoffensif ici, mais la traiter
    // comme absente est ce qui est vrai.
    if (speedKmh === null) return null;

    const limit = track.maxSpeedKmh + params.toleranceKmh;
    if (speedKmh <= limit) return null;

    const overBy = speedKmh - limit;

    return {
      type: 'EXCES_VITESSE',
      severity: overBy >= SPEEDING_SEVERE_MARGIN_KMH ? 'HAUTE' : 'NORMALE',
      triggeredAt: current.fix.deviceTime,
      evidence: {
        callSign: track.callSign,
        // Une décimale : la vitesse est un réel en base, et vingt chiffres
        // significatifs dans un contexte d'alerte relu à la main n'aident
        // personne.
        speedKmh: Math.round(speedKmh * 10) / 10,
        maxSpeedKmh: track.maxSpeedKmh,
        toleranceKmh: params.toleranceKmh,
        overByKmh: Math.round(overBy * 10) / 10,
        lat: current.fix.lat,
        lon: current.fix.lon,
        headingDeg: current.fix.headingDeg,
      },
    };
  },
};
