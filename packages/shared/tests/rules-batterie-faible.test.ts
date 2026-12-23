// `BATTERIE_FAIBLE` (TASKS.md 5.2, 5.7).

import { describe, expect, it } from 'vitest';

import { BATTERIE_FAIBLE_DEFAULTS, BATTERY_CRITICAL_PCT, batterieFaibleRule } from '../src/index';
import { ctx, fix, minutesFromNow, state } from './rules-fixtures';

const params = BATTERIE_FAIBLE_DEFAULTS;

const evaluate = (overrides: Parameters<typeof state>[0]) =>
  batterieFaibleRule.onTick?.(ctx, state(overrides), params) ?? null;

describe('cas nominal', () => {
  it('ne déclenche pas sur une batterie pleine', () => {
    expect(evaluate({ batteryPct: 80 })).toBeNull();
  });

  it('déclenche sous le seuil', () => {
    const decision = evaluate({ batteryPct: 12 });

    expect(decision?.type).toBe('BATTERIE_FAIBLE');
    expect(decision?.evidence['batteryPct']).toBe(12);
    expect(decision?.evidence['thresholdPct']).toBe(20);
  });

  /** À 20 %, il reste des heures : la conduite à tenir est de recharger à la halte. */
  it('reste en sévérité basse près du seuil', () => {
    expect(evaluate({ batteryPct: 19 })?.severity).toBe('BASSE');
  });

  /** À quelques pour cent, l'alerte annonce une perte de liaison prochaine. */
  it('hausse la sévérité quand le niveau devient critique', () => {
    const decision = evaluate({ batteryPct: BATTERY_CRITICAL_PCT });

    expect(decision?.severity).toBe('HAUTE');
    expect(decision?.evidence['critical']).toBe(true);
  });
});

describe('cas limite', () => {
  /** Régler 20 % doit déclencher à 19 %, pas à 20 : le paramètre se lit comme il s'écrit. */
  it('ne déclenche pas au seuil exact', () => {
    expect(evaluate({ batteryPct: 20 })).toBeNull();
  });

  it('déclenche un point sous le seuil', () => {
    expect(evaluate({ batteryPct: 19 })).not.toBeNull();
  });

  it('déclenche à zéro pour cent', () => {
    expect(evaluate({ batteryPct: 0 })?.severity).toBe('HAUTE');
  });

  it('ne déclenche pas sur un véhicule retiré du service', () => {
    expect(evaluate({ batteryPct: 3, isActive: false })).toBeNull();
  });

  it('respecte un seuil reconfiguré', () => {
    const vehicle = state({ batteryPct: 35 });

    expect(batterieFaibleRule.onTick?.(ctx, vehicle, { thresholdPct: 20 })).toBeNull();
    expect(batterieFaibleRule.onTick?.(ctx, vehicle, { thresholdPct: 40 })).not.toBeNull();
  });
});

describe('bruit et trames en retard', () => {
  /**
   * Un terminal qui n'expose pas sa batterie n'a pas une batterie à zéro. La
   * supposer ouvrirait une alerte sur tout un parc dès qu'un modèle ne rapporte
   * pas cette mesure.
   */
  it('ne déclenche pas sur une mesure absente', () => {
    expect(evaluate({ batteryPct: null })).toBeNull();
  });

  /**
   * La mesure lue est celle du terminal (`devices.battery_pct`), tenue à jour à
   * chaque trame et jamais effacée par une trame qui n'en porte pas — la
   * position la plus récente peut donc annoncer `null` sans que l'alerte
   * s'éteigne.
   */
  it("ignore l'absence de mesure dans la dernière position", () => {
    const decision = evaluate({ batteryPct: 9, lastFix: fix({ batteryPct: null }) });

    expect(decision?.evidence['batteryPct']).toBe(9);
  });

  /** Datée de la dernière nouvelle du terminal, faute que celui-ci dise quand il a franchi le seuil. */
  it("date l'alerte de la dernière trame reçue", () => {
    const lastFrameAt = minutesFromNow(-3);

    expect(evaluate({ batteryPct: 8, lastFrameAt })?.triggeredAt).toEqual(lastFrameAt);
  });
});
