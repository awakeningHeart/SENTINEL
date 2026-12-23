// `PERTE_COMM` (TASKS.md 5.2, 5.7).

import { describe, expect, it } from 'vitest';

import { PERTE_COMM_DEFAULTS, perteCommRule } from '../src/index';
import { ctx, fix, minutesFromNow, state } from './rules-fixtures';

const params = PERTE_COMM_DEFAULTS;

const evaluate = (overrides: Parameters<typeof state>[0]) =>
  perteCommRule.onTick?.(ctx, state(overrides), params) ?? null;

describe('cas nominal', () => {
  it('ne déclenche pas sur une liaison vivante', () => {
    expect(evaluate({ lastFrameAt: minutesFromNow(-2) })).toBeNull();
  });

  it('déclenche après le silence paramétré', () => {
    const decision = evaluate({ lastFrameAt: minutesFromNow(-25) });

    expect(decision?.type).toBe('PERTE_COMM');
    expect(decision?.severity).toBe('HAUTE');
    expect(decision?.evidence['silenceMinutes']).toBe(25);
    expect(decision?.evidence['thresholdMinutes']).toBe(20);
  });

  /**
   * La date de l'alerte est celle du début du silence, non celle du balayage
   * qui l'a constaté : sinon la relecture chronologique d'une mission placerait
   * la coupure après des faits qui l'ont suivie.
   */
  it("date l'alerte de la dernière trame reçue", () => {
    const lastFrameAt = minutesFromNow(-40);

    expect(evaluate({ lastFrameAt })?.triggeredAt).toEqual(lastFrameAt);
  });

  it('renvoie le dernier endroit connu, point de départ des recherches', () => {
    const decision = evaluate({
      lastFrameAt: minutesFromNow(-30),
      lastFix: fix({ lat: 13.62, lon: 2.03 }),
    });

    expect(decision?.evidence['lastLat']).toBe(13.62);
    expect(decision?.evidence['lastLon']).toBe(2.03);
  });
});

describe('cas limite', () => {
  it('ne déclenche pas au seuil exact', () => {
    expect(evaluate({ lastFrameAt: minutesFromNow(-20) })).toBeNull();
  });

  it('déclenche une seconde après le seuil', () => {
    const lastFrameAt = new Date(minutesFromNow(-20).getTime() - 1_000);

    expect(evaluate({ lastFrameAt })).not.toBeNull();
  });

  /**
   * Un véhicule dont aucune trame n'est jamais arrivée n'a pas perdu sa
   * liaison : il n'en a jamais eu. L'alerte serait perpétuelle et impossible à
   * résoudre — le bruit exact que PRD.md §2 F5 proscrit.
   */
  it("ne déclenche pas sur un véhicule qui n'a jamais émis", () => {
    expect(evaluate({ lastFrameAt: null, lastFix: null })).toBeNull();
  });

  it('ne déclenche pas sur un véhicule retiré du service', () => {
    expect(evaluate({ isActive: false, lastFrameAt: minutesFromNow(-120) })).toBeNull();
  });

  it('respecte un seuil reconfiguré', () => {
    const vehicle = state({ lastFrameAt: minutesFromNow(-25) });

    expect(perteCommRule.onTick?.(ctx, vehicle, { minutes: 30 })).toBeNull();
    expect(perteCommRule.onTick?.(ctx, vehicle, { minutes: 10 })).not.toBeNull();
  });
});

describe('bruit et trames en retard', () => {
  /**
   * Le cas du scénario `rafale-differee` : le terminal vide sa file, les trames
   * portent des horodatages vieux d'une demi-heure mais arrivent à l'instant.
   * La liaison est vivante — mesurer `deviceTime` la dirait perdue.
   */
  it("mesure la réception et non l'horodatage du terminal", () => {
    const decision = evaluate({
      lastFrameAt: minutesFromNow(-1),
      lastFix: fix({ deviceTime: minutesFromNow(-35), serverTime: minutesFromNow(-1) }),
    });

    expect(decision).toBeNull();
  });

  /**
   * Symétrique : un terminal dont l'horloge avance d'une heure ne doit pas
   * masquer un silence réel.
   */
  it('ne se laisse pas berner par une horloge terminal en avance', () => {
    const decision = evaluate({
      lastFrameAt: minutesFromNow(-45),
      lastFix: fix({ deviceTime: minutesFromNow(60) }),
    });

    expect(decision?.type).toBe('PERTE_COMM');
  });
});
