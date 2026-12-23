import type { FleetSnapshot, FleetVehicle, PositionUpdate } from '@sentinel/shared';
import { describe, expect, it } from 'vitest';

import { applyPositionBatch } from '../lib/realtime/merge';

const MINUTE = 60_000;
const T0 = '2026-08-29T10:00:00.000Z';
const ms = (iso: string): number => Date.parse(iso);
const iso = (base: string, offsetMs: number): string => new Date(ms(base) + offsetMs).toISOString();

function vehicle(
  callSign: string,
  options: { ageMs?: number | null; battery?: number | null; isActive?: boolean } = {},
): FleetVehicle {
  const ageMs = options.ageMs === undefined ? 10_000 : options.ageMs;

  return {
    vehicleId: `id-${callSign}`,
    callSign,
    type: 'CAMION',
    unitId: 'unite-a',
    maxSpeedKmh: 90,
    isActive: options.isActive ?? true,
    status: 'EN_LIGNE',
    lastPosition:
      ageMs === null
        ? null
        : {
            lat: 13.5,
            lon: 2.1,
            deviceTime: iso(T0, -ageMs),
            serverTime: iso(T0, -ageMs + 1_000),
            ageMs,
            receivedAgeMs: Math.max(0, ageMs - 1_000),
            speedKmh: 30,
            headingDeg: 45,
            batteryPct: options.battery === undefined ? 70 : options.battery,
            ignition: true,
          },
  };
}

const snapshotOf = (vehicles: FleetVehicle[], generatedAt = T0): FleetSnapshot => ({
  generatedAt,
  vehicles,
});

function update(callSign: string, deviceTime: string, transitMs = 1_000): PositionUpdate {
  return {
    vehicleId: `id-${callSign}`,
    lat: 13.6,
    lon: 2.2,
    speedKmh: 55,
    headingDeg: 180,
    deviceTime,
    serverTime: iso(deviceTime, transitMs),
  };
}

const find = (snapshot: FleetSnapshot, callSign: string): FleetVehicle | undefined =>
  snapshot.vehicles.find((v) => v.callSign === callSign);

describe('fusion d’un lot dans l’instantané', () => {
  it('déplace le véhicule et rebase ses deux âges sur l’instant du lot', () => {
    const at = iso(T0, 30_000);
    const { snapshot } = applyPositionBatch(snapshotOf([vehicle('A')]), at, [
      update('A', iso(at, -4_000), 1_500),
    ]);

    const position = find(snapshot, 'A')?.lastPosition;
    expect(position?.lat).toBe(13.6);
    expect(position?.ageMs).toBe(4_000);
    // `serverTime` est postérieur de 1,5 s au relevé : l'âge de réception est
    // d'autant plus court.
    expect(position?.receivedAgeMs).toBe(2_500);
    expect(snapshot.generatedAt).toBe(at);
  });

  it('fait vieillir les véhicules que le lot ne touche pas', () => {
    // Le rebasage qu'on oublie : sans lui, un véhicule silencieux afficherait
    // indéfiniment l'âge qu'il avait au chargement de la page.
    const { snapshot } = applyPositionBatch(
      snapshotOf([vehicle('A', { ageMs: 10_000 }), vehicle('MUET', { ageMs: 20_000 })]),
      iso(T0, 30_000),
      [update('A', iso(T0, 28_000))],
    );

    expect(find(snapshot, 'MUET')?.lastPosition?.ageMs).toBe(20_000 + 30_000);
    expect(find(snapshot, 'MUET')?.lastPosition?.receivedAgeMs).toBe(19_000 + 30_000);
  });

  it('recalcule le statut de tout le monde', () => {
    const { snapshot } = applyPositionBatch(
      snapshotOf([
        vehicle('BOUGE', { ageMs: 10 * MINUTE }),
        vehicle('MUET', { ageMs: 4 * MINUTE }),
      ]),
      iso(T0, 2 * MINUTE),
      [update('BOUGE', iso(T0, 2 * MINUTE - 1_000))],
    );

    // Celui qui vient d'émettre repasse au vert…
    expect(find(snapshot, 'BOUGE')?.status).toBe('EN_LIGNE');
    // …et le silencieux franchit le seuil sans que rien n'ait été demandé.
    expect(find(snapshot, 'MUET')?.status).toBe('RETARD');
  });

  it('conserve batterie et contact, que le fil ne transporte pas', () => {
    // Les remettre à `null` ferait disparaître la batterie de la fiche à la
    // première trame reçue, et l'opérateur y lirait « non rapportée ».
    const { snapshot } = applyPositionBatch(
      snapshotOf([vehicle('A', { battery: 42 })]),
      iso(T0, 10_000),
      [update('A', iso(T0, 9_000))],
    );

    expect(find(snapshot, 'A')?.lastPosition?.batteryPct).toBe(42);
    expect(find(snapshot, 'A')?.lastPosition?.ignition).toBe(true);
  });

  it('donne une position à un véhicule qui n’en avait aucune', () => {
    const { snapshot } = applyPositionBatch(
      snapshotOf([vehicle('JAMAIS', { ageMs: null })]),
      iso(T0, 10_000),
      [update('JAMAIS', iso(T0, 9_000))],
    );

    expect(find(snapshot, 'JAMAIS')?.lastPosition?.lat).toBe(13.6);
    expect(find(snapshot, 'JAMAIS')?.status).toBe('EN_LIGNE');
    // Aucune batterie connue : elle n'est pas inventée pour autant.
    expect(find(snapshot, 'JAMAIS')?.lastPosition?.batteryPct).toBeNull();
  });

  it('ignore une trame plus ancienne que celle déjà connue', () => {
    // Le rattrapage qui double un lot temps réel : sans garde, le marqueur
    // reculerait.
    const before = snapshotOf([vehicle('A', { ageMs: 5_000 })]);
    const { snapshot } = applyPositionBatch(before, iso(T0, 10_000), [
      update('A', iso(T0, -60_000)),
    ]);

    expect(find(snapshot, 'A')?.lastPosition?.lat).toBe(13.5);
    // Mais elle vieillit tout de même du temps écoulé.
    expect(find(snapshot, 'A')?.lastPosition?.ageMs).toBe(15_000);
  });

  it('ne garde qu’une position par véhicule dans un même lot', () => {
    const at = iso(T0, 20_000);
    const { snapshot } = applyPositionBatch(snapshotOf([vehicle('A')]), at, [
      { ...update('A', iso(at, -10_000)), lat: 1 },
      { ...update('A', iso(at, -1_000)), lat: 2 },
      { ...update('A', iso(at, -5_000)), lat: 3 },
    ]);

    // La plus récente au sens du terminal, quel que soit l'ordre du tableau.
    expect(find(snapshot, 'A')?.lastPosition?.lat).toBe(2);
  });

  it('ne remonte pas l’instantané dans le temps', () => {
    // Une réponse de rattrapage datée d'avant le dernier lot temps réel.
    const current = snapshotOf([vehicle('A')], iso(T0, 60_000));
    const { snapshot } = applyPositionBatch(current, T0, []);

    expect(snapshot.generatedAt).toBe(iso(T0, 60_000));
    // Et les âges ne rajeunissent pas non plus.
    expect(find(snapshot, 'A')?.lastPosition?.ageMs).toBe(10_000);
  });

  it('signale les véhicules absents du répertoire', () => {
    const { snapshot, unknown } = applyPositionBatch(snapshotOf([vehicle('A')]), iso(T0, 10_000), [
      update('A', iso(T0, 9_000)),
      update('NEUF', iso(T0, 9_000)),
    ]);

    // Une position ne porte ni indicatif, ni type, ni unité : la ligne ne peut
    // pas être inventée, seul un instantané complet l'apportera.
    expect(unknown).toEqual(['id-NEUF']);
    expect(snapshot.vehicles).toHaveLength(1);
  });

  it('laisse l’instantané intact devant un horodatage illisible', () => {
    const before = snapshotOf([vehicle('A')]);
    const { snapshot, unknown } = applyPositionBatch(before, 'pas une date', [
      update('A', iso(T0, 9_000)),
    ]);

    // Rebaser tous les âges sur `NaN` les rendrait tous invalides d'un coup.
    expect(snapshot).toBe(before);
    expect(unknown).toEqual([]);
  });

  it('écarte une trame dont le relevé est illisible', () => {
    const { snapshot, unknown } = applyPositionBatch(
      snapshotOf([vehicle('A')]),
      iso(T0, 10_000),
      // Construite à la main : le relevé est illisible, donc l'aide ne peut
      // pas en dériver l'instant de réception.
      [{ ...update('A', T0), deviceTime: 'pas une date' }],
    );

    expect(find(snapshot, 'A')?.lastPosition?.lat).toBe(13.5);
    expect(unknown).toEqual([]);
  });
});
