import {
  BATTERIE_FAIBLE_DEFAULTS,
  BATTERY_CRITICAL_PCT,
  DEFAULT_BATTERY_THRESHOLD_PCT,
  batterieFaibleRule,
} from '@sentinel/shared';
import type { FleetPosition, VehicleState } from '@sentinel/shared';
import { describe, expect, it } from 'vitest';

import { DELAYED_AFTER_MS, batteryLevel, readPosition } from '../lib/fleet/reading';

const MINUTE = 60_000;

function position(overrides: Partial<FleetPosition> = {}): FleetPosition {
  return {
    lat: 13.51,
    lon: 2.11,
    deviceTime: '2026-08-29T10:00:00.000Z',
    serverTime: '2026-08-29T10:00:02.000Z',
    ageMs: 12_000,
    receivedAgeMs: 10_000,
    speedKmh: 42,
    headingDeg: 90,
    batteryPct: 80,
    ignition: true,
    ...overrides,
  };
}

describe('lecture des deux âges', () => {
  it('vieillit les deux âges du même temps écoulé', () => {
    const reading = readPosition(position(), 5 * MINUTE);

    expect(reading.positionAgeMs).toBe(12_000 + 5 * MINUTE);
    expect(reading.receivedAgeMs).toBe(10_000 + 5 * MINUTE);
  });

  it('laisse l’écart entre les deux inchangé', () => {
    // Le transit est figé à l'arrivée de la trame : ce qui passe ensuite passe
    // pour les deux également.
    const immediat = readPosition(position(), 0);
    const plusTard = readPosition(position(), 30 * MINUTE);

    expect(immediat.transitMs).toBe(2_000);
    expect(plusTard.transitMs).toBe(2_000);
  });

  it('ne signale pas de trame différée en marche normale', () => {
    // Deux secondes de transit : la latence ordinaire du lien.
    expect(readPosition(position(), 0).delayed).toBe(false);
  });

  it('signale un lot rattrapé', () => {
    // Le scénario `rafale-differee` : trente minutes de points stockés hors
    // couverture, renvoyés d'un coup. Sans ce signal, l'opérateur lit
    // « position vieille de 30 min » et croit le véhicule immobile.
    const rattrape = readPosition(position({ ageMs: 30 * MINUTE, receivedAgeMs: 5_000 }), 0);

    expect(rattrape.delayed).toBe(true);
    expect(rattrape.transitMs).toBe(30 * MINUTE - 5_000);
  });

  it('place la bascule exactement au seuil déclaré', () => {
    const juste = readPosition(position({ ageMs: DELAYED_AFTER_MS, receivedAgeMs: 0 }), 0);
    const juxte = readPosition(position({ ageMs: DELAYED_AFTER_MS - 1, receivedAgeMs: 0 }), 0);

    expect(juste.delayed).toBe(true);
    expect(juxte.delayed).toBe(false);
  });

  it('refuse un transit négatif', () => {
    // Horloge de terminal en avance — l'ingestion la tolère à cinq minutes
    // près. Afficher « reçue avant d'être relevée » serait absurde.
    const reading = readPosition(position({ ageMs: 1_000, receivedAgeMs: 9_000 }), 0);
    expect(reading.transitMs).toBe(0);
    expect(reading.delayed).toBe(false);
  });

  it('ne rajeunit pas une position sur une horloge qui recule', () => {
    const reading = readPosition(position(), -60_000);
    expect(reading.positionAgeMs).toBe(12_000);
  });
});

describe('niveau de batterie', () => {
  it('classe selon les seuils partagés', () => {
    expect(batteryLevel(null)).toBe('inconnu');
    expect(batteryLevel(80)).toBe('normal');
    expect(batteryLevel(DEFAULT_BATTERY_THRESHOLD_PCT)).toBe('normal');
    expect(batteryLevel(DEFAULT_BATTERY_THRESHOLD_PCT - 1)).toBe('faible');
    expect(batteryLevel(BATTERY_CRITICAL_PCT)).toBe('critique');
    expect(batteryLevel(1)).toBe('critique');
  });

  /**
   * Le test qui compte : la fiche et la règle d'alerte doivent basculer au même
   * pourcentage. Un véhicule affiché « faible » sans alerte ouverte — ou
   * l'inverse — ferait douter de l'un ou de l'autre, et c'est le genre d'écart
   * qui ne se découvre qu'en exploitation.
   */
  it("s'accorde avec la règle BATTERIE_FAIBLE à chaque pourcentage", () => {
    const vehicle = (batteryPct: number | null): VehicleState => ({
      vehicleId: '11111111-1111-4111-8111-111111111111',
      unitId: '22222222-2222-4222-8222-222222222222',
      callSign: 'NIA-01',
      maxSpeedKmh: 110,
      isActive: true,
      lastFix: null,
      lastFrameAt: new Date('2026-08-29T10:00:00.000Z'),
      stationarySince: null,
      batteryPct,
    });

    const ctx = { now: new Date('2026-08-29T10:00:00.000Z') };

    for (let pct = 0; pct <= 100; pct += 1) {
      const decision = batterieFaibleRule.onTick?.(ctx, vehicle(pct), BATTERIE_FAIBLE_DEFAULTS);
      const level = batteryLevel(pct);

      // La règle s'ouvre exactement quand la fiche cesse de dire « normal ».
      expect(decision !== null && decision !== undefined).toBe(level !== 'normal');

      if (decision) {
        // Et elle hausse la sévérité exactement quand la fiche dit « critique ».
        expect(decision.severity === 'HAUTE').toBe(level === 'critique');
      }
    }

    // Aucune mesure : ni alerte, ni jugement.
    expect(batterieFaibleRule.onTick?.(ctx, vehicle(null), BATTERIE_FAIBLE_DEFAULTS)).toBeNull();
    expect(batteryLevel(null)).toBe('inconnu');
  });
});
