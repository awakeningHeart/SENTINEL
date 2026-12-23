// `IMMOBILISATION` (TASKS.md 5.2, 5.7).

import { describe, expect, it } from 'vitest';

import { IMMOBILISATION_DEFAULTS, immobilisationRule } from '../src/index';
import { ctx, fix, minutesFromNow, state } from './rules-fixtures';

const params = IMMOBILISATION_DEFAULTS;

const evaluate = (overrides: Parameters<typeof state>[0]) =>
  immobilisationRule.onTick?.(ctx, state(overrides), params) ?? null;

/** Dernière position reçue : une minute, soit un balayage de retard. */
const NOW_FIX = minutesFromNow(-1);

/** Véhicule arrêté depuis `minutes`, émettant toujours. */
const stopped = (minutes: number): Parameters<typeof state>[0] => ({
  stationarySince: minutesFromNow(-minutes),
  lastFix: fix({ speedKmh: 0, deviceTime: NOW_FIX }),
  lastFrameAt: NOW_FIX,
});

describe('cas nominal', () => {
  it('ne déclenche pas sur un véhicule en mouvement', () => {
    expect(evaluate({ stationarySince: null })).toBeNull();
  });

  it('ne déclenche pas sur un arrêt court', () => {
    expect(evaluate(stopped(12))).toBeNull();
  });

  it('déclenche après trente minutes immobile', () => {
    const decision = evaluate(stopped(45));

    expect(decision?.type).toBe('IMMOBILISATION');
    expect(decision?.severity).toBe('NORMALE');
    expect(decision?.evidence['thresholdMinutes']).toBe(30);
    expect(decision?.evidence['speedThresholdKmh']).toBe(3);
  });

  /** L'incident commence quand le véhicule s'est arrêté, pas quand on le voit. */
  it("date l'alerte du début de l'immobilité", () => {
    const stationarySince = minutesFromNow(-50);
    const decision = evaluate({ ...stopped(50), stationarySince });

    expect(decision?.triggeredAt).toEqual(stationarySince);
  });
});

describe('cas limite', () => {
  it('ne déclenche pas au seuil exact', () => {
    // Trente minutes pile entre `stationarySince` et la dernière position.
    const decision = evaluate({
      stationarySince: new Date(NOW_FIX.getTime() - 30 * 60_000),
      lastFix: fix({ speedKmh: 0, deviceTime: NOW_FIX }),
    });

    expect(decision).toBeNull();
  });

  it('ne déclenche pas sur un véhicule retiré du service', () => {
    expect(evaluate({ ...stopped(90), isActive: false })).toBeNull();
  });

  it('ne déclenche pas sans position connue', () => {
    expect(evaluate({ lastFix: null, stationarySince: minutesFromNow(-90) })).toBeNull();
  });

  it('respecte un seuil reconfiguré', () => {
    const vehicle = state(stopped(20));

    expect(immobilisationRule.onTick?.(ctx, vehicle, { minutes: 30 })).toBeNull();
    expect(immobilisationRule.onTick?.(ctx, vehicle, { minutes: 10 })).not.toBeNull();
  });
});

describe('bruit et trames en retard', () => {
  /**
   * Un véhicule qui s'est tu il y a deux heures était peut-être arrêté à ce
   * moment-là — mais on ne l'observe plus. C'est un cas pour `PERTE_COMM` ;
   * ouvrir les deux alerterait deux fois sur un seul fait, dont une sur une
   * immobilité supposée.
   */
  it('cède la place à PERTE_COMM quand la liaison est morte', () => {
    const decision = evaluate({
      stationarySince: minutesFromNow(-180),
      lastFix: fix({ speedKmh: 0, deviceTime: minutesFromNow(-120) }),
      lastFrameAt: minutesFromNow(-120),
    });

    expect(decision).toBeNull();
  });

  /**
   * Le scénario `rafale-differee` : trente minutes d'immobilité remontent d'un
   * coup. La durée se lit sur l'horloge du terminal — l'alerte doit s'ouvrir à
   * la lecture des points, sans attendre trente minutes de plus.
   */
  it("mesure la durée sur l'horloge du terminal", () => {
    const decision = evaluate({
      stationarySince: minutesFromNow(-40),
      lastFix: fix({ speedKmh: 0, deviceTime: minutesFromNow(-2), serverTime: NOW_FIX }),
      lastFrameAt: NOW_FIX,
    });

    expect(decision?.evidence['stillMinutes']).toBe(38);
  });
});
