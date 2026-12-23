// Fabriques communes aux tests de règles (TASKS.md 5.7).
//
// Chaque test n'écrit que ce qu'il éprouve : un cas de bruit GPS parle de
// distances, pas de plaques d'immatriculation. Tout le reste vient d'ici, avec
// des valeurs plausibles — un véhicule léger de Niamey, dont le seuil de vitesse
// est celui du seed.

import type { TrackPoint, VehicleFix, VehicleState, VehicleTrack, ZoneReading } from '../src/index';

export const NOW = new Date('2026-08-17T12:00:00.000Z');

export const VEHICLE_ID = '11111111-1111-4111-8111-111111111111';
export const UNIT_ID = '22222222-2222-4222-8222-222222222222';
export const ZONE_OPS_ID = '33333333-3333-4333-8333-333333333333';
export const ZONE_INTERDITE_ID = '44444444-4444-4444-8444-444444444444';

export const ctx = { now: NOW };

/** Instant relatif à `NOW`, en minutes. Négatif = passé. */
export const minutesFromNow = (minutes: number): Date => new Date(NOW.getTime() + minutes * 60_000);

export function fix(overrides: Partial<VehicleFix> = {}): VehicleFix {
  return {
    lat: 13.51,
    lon: 2.11,
    speedKmh: 45,
    headingDeg: 90,
    deviceTime: NOW,
    serverTime: NOW,
    batteryPct: 80,
    ...overrides,
  };
}

export function state(overrides: Partial<VehicleState> = {}): VehicleState {
  return {
    vehicleId: VEHICLE_ID,
    unitId: UNIT_ID,
    callSign: 'NIA-01',
    maxSpeedKmh: 110,
    isActive: true,
    lastFix: fix(),
    lastFrameAt: NOW,
    stationarySince: null,
    batteryPct: 80,
    ...overrides,
  };
}

export function zone(overrides: Partial<ZoneReading> = {}): ZoneReading {
  return {
    geofenceId: ZONE_OPS_ID,
    name: "Zone d'opérations — Niamey",
    kind: 'AUTORISEE',
    signedDistanceM: 4_000,
    ...overrides,
  };
}

export function point(
  fixOverrides: Partial<VehicleFix>,
  zones: readonly ZoneReading[],
): TrackPoint {
  return { fix: fix(fixOverrides), zones };
}

export function track(
  recent: readonly TrackPoint[],
  overrides: Partial<VehicleTrack> = {},
): VehicleTrack {
  return {
    vehicleId: VEHICLE_ID,
    unitId: UNIT_ID,
    callSign: 'NIA-01',
    maxSpeedKmh: 110,
    isActive: true,
    recent,
    ...overrides,
  };
}
