// `BATTERIE_FAIBLE` — « `batteryPct` sous seuil », 20 % par défaut
// (PRD.md §2 F5).
//
// Rangée avec les règles périodiques par TASKS.md 5.2, et non évaluée à chaque
// trame, pour une raison qui n'est pas de commodité : une batterie qui oscille
// autour du seuil — ce que font toutes les batteries, la tension remontant
// moteur tournant — produirait à chaque trame une évaluation dont seule
// l'anti-rebond empêcherait le bruit. Au tick, la mesure lue est la dernière
// connue du terminal (`devices.battery_pct`), et une seule décision est prise
// par minute.
//
// **Le niveau vient du terminal, pas de la position.** `devices.battery_pct` est
// tenu par le trigger `positions_touch_device`, qui ne l'écrase pas quand une
// trame n'en porte pas. Lire la valeur dans `vehicle_last_position` donnerait
// `null` dès qu'une trame arrive sans mesure, et l'alerte s'éteindrait toute
// seule sans que la batterie soit remontée.

import { DEFAULT_BATTERY_THRESHOLD_PCT } from '../alerts';
import type { AlertDecision, Rule, RuleContext, VehicleState } from './types';

export type BatterieFaibleParams = { thresholdPct: number };

export const BATTERIE_FAIBLE_DEFAULTS: BatterieFaibleParams = {
  thresholdPct: DEFAULT_BATTERY_THRESHOLD_PCT,
};

/**
 * En dessous de ce niveau, le terminal est à quelques dizaines de minutes de
 * s'éteindre : l'alerte cesse d'être un rappel logistique et devient
 * l'annonce d'une perte de liaison prochaine.
 */
export const BATTERY_CRITICAL_PCT = 5;

export const batterieFaibleRule: Rule<BatterieFaibleParams> = {
  type: 'BATTERIE_FAIBLE',
  /**
   * `BASSE` par défaut : à 20 %, il reste des heures et la conduite à tenir est
   * de recharger à la prochaine halte. La règle hausse d'elle-même la sévérité
   * quand le niveau devient critique — c'est la seule des six à moduler, et
   * c'est ce que la place ouverte dans `AlertDecision` sert à exprimer.
   */
  severity: 'BASSE',
  trigger: 'tick',

  onTick(
    ctx: RuleContext,
    vehicle: VehicleState,
    params: BatterieFaibleParams,
  ): AlertDecision | null {
    if (!vehicle.isActive) return null;

    const level = vehicle.batteryPct;

    // Aucune mesure connue : un terminal qui ne rapporte pas sa batterie n'a pas
    // une batterie à zéro. Le supposer ouvrirait une alerte sur tout le parc dès
    // qu'un modèle de terminal n'expose pas cette donnée.
    if (level === null) return null;

    // Au seuil exact, la batterie n'est pas « sous le seuil ». Le paramètre se
    // lit alors comme il s'écrit : régler 20 % déclenche à 19 %.
    if (level >= params.thresholdPct) return null;

    const critical = level <= BATTERY_CRITICAL_PCT;

    return {
      type: 'BATTERIE_FAIBLE',
      severity: critical ? 'HAUTE' : 'BASSE',
      // L'instant de constatation, faute de mieux : le terminal ne dit pas
      // quand il a franchi le seuil, seulement où il en est. C'est la seule
      // des six règles dont la date est celle de l'évaluation, et le tick de
      // 60 s borne l'écart.
      triggeredAt: vehicle.lastFrameAt ?? ctx.now,
      evidence: {
        callSign: vehicle.callSign,
        batteryPct: level,
        thresholdPct: params.thresholdPct,
        critical,
      },
    };
  },
};
