import { describe, expect, it } from 'vitest';

import { overviewOf, sharesOf } from '../lib/fleet/overview';
import type { FleetVehicle } from '@sentinel/shared';

/** Un véhicule d'essai : seul ce qui compte pour le calcul est renseigné. */
function vehicle(
  callSign: string,
  options: { ageMs?: number | null; speed?: number | null; active?: boolean } = {},
): FleetVehicle {
  const ageMs = options.ageMs === undefined ? 10_000 : options.ageMs;

  return {
    vehicleId: `id-${callSign}`,
    callSign,
    type: 'LEGER',
    unitId: 'unite',
    maxSpeedKmh: 110,
    isActive: options.active ?? true,
    status: 'EN_LIGNE',
    lastPosition:
      ageMs === null
        ? null
        : {
            lat: 13.5,
            lon: 2.1,
            deviceTime: '2026-08-30T10:00:00.000Z',
            serverTime: '2026-08-30T10:00:00.000Z',
            ageMs,
            receivedAgeMs: ageMs,
            speedKmh: options.speed ?? 0,
            headingDeg: 90,
            batteryPct: 80,
            ignition: true,
          },
  };
}

describe('overviewOf', () => {
  it('classe chaque véhicule dans une colonne et une seule', () => {
    const overview = overviewOf(
      [
        vehicle('A', { speed: 60 }),
        vehicle('B', { speed: 0 }),
        // Vingt-cinq minutes de silence : au-delà du seuil de perte de
        // liaison, qui est de vingt.
        vehicle('C', { ageMs: 25 * 60_000, speed: 50 }),
      ],
      0,
    );

    expect(overview.tracked).toBe(3);
    expect(overview.moving + overview.still + overview.offline).toBe(3);
    expect(overview.offline).toBe(1);
  });

  it('range le retard de transmission avec les véhicules en service', () => {
    // Entre cinq et vingt minutes, la liaison traîne mais la position reste
    // exploitable : le véhicule roule toujours, et le dire « hors ligne »
    // ferait clignoter la moitié de la flotte à la première zone d'ombre.
    const overview = overviewOf([vehicle('A', { ageMs: 10 * 60_000, speed: 45 })], 0);

    expect(overview.moving).toBe(1);
    expect(overview.offline).toBe(0);
    // Elle n'est pas « en ligne » pour autant : la barre d'état compte les
    // liaisons saines, pas les véhicules suivis.
    expect(overview.online).toBe(0);
  });

  it('ne compte pas comme immobile un véhicule dont on n’a plus de nouvelles', () => {
    // Le défaut à éviter : un véhicule silencieux dont la dernière trame disait
    // 0 km/h passerait pour stationné, alors qu'on ignore ce qu'il fait.
    const overview = overviewOf([vehicle('A', { ageMs: 30 * 60_000, speed: 0 })], 0);

    expect(overview.still).toBe(0);
    expect(overview.offline).toBe(1);
  });

  it('écarte le matériel retiré du service, sans le compter hors ligne', () => {
    const overview = overviewOf([vehicle('A', { speed: 40 }), vehicle('B', { active: false })], 0);

    expect(overview.tracked).toBe(1);
    expect(overview.offline).toBe(0);
  });

  it('ne moyenne que les véhicules qui roulent', () => {
    // Deux à 60, un à l'arrêt : la moyenne est 60, pas 40. Inclure l'arrêt
    // donnerait un chiffre qui ne décrit aucun véhicule.
    const overview = overviewOf(
      [vehicle('A', { speed: 60 }), vehicle('B', { speed: 60 }), vehicle('C', { speed: 0 })],
      0,
    );

    expect(overview.averageSpeedKmh).toBe(60);
  });

  it('rend la trame la plus fraîche, vieillie du temps écoulé', () => {
    const overview = overviewOf(
      [vehicle('A', { ageMs: 60_000 }), vehicle('B', { ageMs: 5_000 })],
      2_000,
    );

    expect(overview.freshestAgeMs).toBe(7_000);
  });

  it('ne tient pas un point sous 2 km/h pour du mouvement', () => {
    // Bruit GPS : un véhicule à l'arrêt dérive de quelques dixièmes.
    const overview = overviewOf([vehicle('A', { speed: 1.4 })], 0);

    expect(overview.moving).toBe(0);
    expect(overview.still).toBe(1);
    expect(overview.averageSpeedKmh).toBeNull();
  });
});

describe('sharesOf', () => {
  it('rend des parts dont la somme fait exactement cent', () => {
    // Trois tiers arrondis séparément donnent 99 ou 102, et l'anneau montre un
    // secteur manquant ou débordant.
    const overview = overviewOf(
      [
        vehicle('A', { speed: 50 }),
        vehicle('B', { speed: 0 }),
        vehicle('C', { ageMs: 40 * 60_000 }),
      ],
      0,
    );

    const shares = sharesOf(overview);
    expect(shares.moving + shares.still + shares.offline).toBe(100);
  });

  it('ne divise pas par zéro sur une flotte vide', () => {
    expect(sharesOf(overviewOf([], 0))).toEqual({ moving: 0, still: 0, offline: 0 });
  });
});
