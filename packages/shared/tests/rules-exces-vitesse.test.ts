// `EXCES_VITESSE` (TASKS.md 5.4, 5.7).

import { describe, expect, it } from 'vitest';

import { EXCES_VITESSE_DEFAULTS, SPEEDING_SEVERE_MARGIN_KMH, excesVitesseRule } from '../src/index';
import { ctx, minutesFromNow, point, track } from './rules-fixtures';

const params = EXCES_VITESSE_DEFAULTS;

/** Une trace d'un seul point : la règle n'en demande pas davantage. */
const at = (speedKmh: number | null, maxSpeedKmh = 110) =>
  excesVitesseRule.onPosition?.(ctx, track([point({ speedKmh }, [])], { maxSpeedKmh }), params) ??
  null;

describe('cas nominal', () => {
  it('ne déclenche pas sous le seuil du véhicule', () => {
    expect(at(95)).toBeNull();
  });

  it('déclenche au-dessus du seuil et de la tolérance', () => {
    const decision = at(140);

    expect(decision?.type).toBe('EXCES_VITESSE');
    expect(decision?.severity).toBe('NORMALE');
    expect(decision?.evidence['maxSpeedKmh']).toBe(110);
    expect(decision?.evidence['overByKmh']).toBe(25);
  });

  /**
   * Tout le sujet de la règle : le seuil vient du véhicule. Une citerne à
   * 100 km/h est un incident, un véhicule léger à la même allure ne l'est pas.
   */
  it('applique le seuil du type de véhicule', () => {
    expect(at(100, 110)).toBeNull();
    expect(at(100, 70)).not.toBeNull();
  });

  it("date l'alerte de la position fautive", () => {
    const decision = excesVitesseRule.onPosition?.(
      ctx,
      track([point({ speedKmh: 160, deviceTime: minutesFromNow(-3) }, [])]),
      params,
    );

    expect(decision?.triggeredAt).toEqual(minutesFromNow(-3));
  });
});

describe('cas limite', () => {
  /** La tolérance absorbe l'imprécision de la mesure Doppler. */
  it('ne déclenche pas dans la tolérance', () => {
    expect(at(113)).toBeNull();
  });

  it('ne déclenche pas au seuil toléré exact', () => {
    expect(at(115)).toBeNull();
  });

  it('déclenche juste au-delà', () => {
    expect(at(115.5)).not.toBeNull();
  });

  it('hausse la sévérité sur un dépassement large', () => {
    expect(at(115 + SPEEDING_SEVERE_MARGIN_KMH)?.severity).toBe('HAUTE');
  });

  it('ne déclenche pas sur un véhicule retiré du service', () => {
    const recent = [point({ speedKmh: 200 }, [])];

    expect(
      excesVitesseRule.onPosition?.(ctx, track(recent, { isActive: false }), params),
    ).toBeNull();
  });

  it('respecte une tolérance reconfigurée', () => {
    const recent = [point({ speedKmh: 130 }, [])];

    expect(excesVitesseRule.onPosition?.(ctx, track(recent), { toleranceKmh: 5 })).not.toBeNull();
    expect(excesVitesseRule.onPosition?.(ctx, track(recent), { toleranceKmh: 30 })).toBeNull();
  });
});

describe('bruit et trames en retard', () => {
  /**
   * Certains terminaux n'émettent la vitesse Doppler qu'au-dessus d'un seuil de
   * mouvement : une trame sans vitesse n'est pas une trame à vitesse nulle.
   */
  it('ne déclenche pas sur une trame sans vitesse', () => {
    expect(at(null)).toBeNull();
  });

  /**
   * La trace est ordonnée par `deviceTime` décroissant : c'est la position la
   * plus récente qui est jugée, non la dernière arrivée. Un lot différé qui
   * remonte une pointe de vitesse ancienne ne fait pas juger le véhicule sur
   * elle — la pointe reste visible en tête de trace le jour où elle est bien la
   * plus récente.
   */
  it('juge la position la plus récente de la trace', () => {
    const decision = excesVitesseRule.onPosition?.(
      ctx,
      track([
        point({ speedKmh: 60, deviceTime: minutesFromNow(0) }, []),
        point({ speedKmh: 210, deviceTime: minutesFromNow(-30) }, []),
      ]),
      params,
    );

    expect(decision).toBeNull();
  });

  it('arrondit la vitesse rapportée à la décimale', () => {
    expect(at(137.348)?.evidence['speedKmh']).toBe(137.3);
  });
});
