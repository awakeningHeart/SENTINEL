import type { FleetSnapshot, FleetVehicle } from '@sentinel/shared';
import { describe, expect, it } from 'vitest';

import { fleetBounds, fleetToFeatures, withoutPosition } from '../lib/map/geojson';

const MINUTE = 60_000;

function vehicle(
  callSign: string,
  options: {
    lat?: number;
    lon?: number;
    ageMs?: number | null;
    headingDeg?: number | null;
    speedKmh?: number | null;
    isActive?: boolean;
  } = {},
): FleetVehicle {
  const ageMs = options.ageMs === undefined ? 10_000 : options.ageMs;

  return {
    vehicleId: `1111111${callSign.length}-1111-4111-8111-111111111111`,
    callSign,
    type: 'CAMION',
    unitId: '22222222-2222-4222-8222-222222222222',
    maxSpeedKmh: 90,
    isActive: options.isActive ?? true,
    status: 'EN_LIGNE',
    lastPosition:
      ageMs === null
        ? null
        : {
            lat: options.lat ?? 13.51,
            lon: options.lon ?? 2.11,
            deviceTime: '2026-08-29T10:00:00.000Z',
            serverTime: '2026-08-29T10:00:00.000Z',
            ageMs,
            receivedAgeMs: ageMs,
            speedKmh: options.speedKmh === undefined ? 40 : options.speedKmh,
            headingDeg: options.headingDeg === undefined ? 135 : options.headingDeg,
            batteryPct: 70,
            ignition: true,
          },
  };
}

const snapshotOf = (vehicles: FleetVehicle[]): FleetSnapshot => ({
  generatedAt: '2026-08-29T10:00:00.000Z',
  vehicles,
});

describe('mise en couche de points', () => {
  it('place un véhicule en [longitude, latitude]', () => {
    // L'ordre GeoJSON est l'inverse de l'ordre courant : inversé, un véhicule
    // de Niamey se retrouverait au large de la Somalie.
    const collection = fleetToFeatures(
      snapshotOf([vehicle('NIA-01', { lat: 13.51, lon: 2.11 })]),
      0,
    );

    expect(collection.features[0]?.geometry.coordinates).toEqual([2.11, 13.51]);
  });

  it('écarte les véhicules sans position, et les rend lisibles ailleurs', () => {
    const snapshot = snapshotOf([vehicle('NIA-01'), vehicle('NIA-02', { ageMs: null })]);

    // Les poser au centre de la carte inventerait une position.
    expect(fleetToFeatures(snapshot, 0).features).toHaveLength(1);
    expect(withoutPosition(snapshot).map((v) => v.callSign)).toEqual(['NIA-02']);
  });

  it('recalcule le statut à l’instant courant, sans faire confiance au serveur', () => {
    // Le champ `status` de l'instantané dit EN_LIGNE ; six minutes ont passé.
    const collection = fleetToFeatures(
      snapshotOf([vehicle('NIA-01', { ageMs: 4 * MINUTE })]),
      2 * MINUTE,
    );

    expect(collection.features[0]?.properties.status).toBe('RETARD');
    expect(collection.features[0]?.properties.icone).toBe('vehicule-retard-cap');
  });

  it('distingue le cap connu du cap inconnu', () => {
    const collection = fleetToFeatures(
      snapshotOf([vehicle('AVEC', { headingDeg: 42 }), vehicle('SANS', { headingDeg: null })]),
      0,
    );

    expect(collection.features[0]?.properties).toMatchObject({ cap: true, headingDeg: 42 });
    // `headingDeg` retombe à zéro, mais `cap` dit qu'il ne veut rien dire :
    // sans lui, ce véhicule serait dessiné pointant plein nord.
    expect(collection.features[1]?.properties).toMatchObject({ cap: false, headingDeg: 0 });
    expect(collection.features[1]?.properties.icone).toBe('vehicule-en_ligne');
  });

  it("dit la vitesse tant que la liaison tient, l'âge dès qu'elle lâche", () => {
    const collection = fleetToFeatures(
      snapshotOf([vehicle('BON', { ageMs: 10_000 }), vehicle('VIEUX', { ageMs: 7 * MINUTE })]),
      0,
    );

    // La vitesse est ce qu'on lit sur un véhicule qui répond (design SITAC
    // v2) ; sur celui qui a décroché elle dirait au présent ce qu'on ne sait
    // plus, et l'âge de la trame prend sa place.
    expect(collection.features[0]?.properties.libelle).toBe('BON\n40 km/h');
    expect(collection.features[1]?.properties.libelle).toBe('VIEUX\n7 min');
  });

  it("n'encombre pas les marqueurs à l'arrêt d'un « 0 km/h »", () => {
    // Mise à l'échelle du design, qui compte six véhicules quand SENTINEL en
    // porte deux cents : répété sur cinquante marqueurs immobiles, le zéro
    // cacherait les lignes qui comptent.
    const collection = fleetToFeatures(snapshotOf([vehicle('GARE', { speedKmh: 0 })]), 0);

    expect(collection.features[0]?.properties.libelle).toBe('GARE');
  });

  it('donne un identifiant numérique distinct à chaque marqueur', () => {
    // `feature-state` en a besoin pour la sélection de la tâche 7.4.
    const collection = fleetToFeatures(snapshotOf([vehicle('A'), vehicle('B'), vehicle('C')]), 0);

    const ids = collection.features.map((feature) => feature.id);
    expect(ids.every((id) => typeof id === 'number')).toBe(true);
    expect(new Set(ids).size).toBe(3);
  });
});

describe('emprise de la flotte', () => {
  it('encadre tous les véhicules placés', () => {
    const collection = fleetToFeatures(
      snapshotOf([
        vehicle('A', { lat: 13.4, lon: 2.0 }),
        vehicle('B', { lat: 13.7, lon: 2.4 }),
        vehicle('C', { lat: 13.5, lon: 2.2 }),
      ]),
      0,
    );

    expect(fleetBounds(collection)).toEqual([2.0, 13.4, 2.4, 13.7]);
  });

  it('rend une emprise ponctuelle pour un seul véhicule', () => {
    const collection = fleetToFeatures(snapshotOf([vehicle('A', { lat: 13.5, lon: 2.1 })]), 0);
    expect(fleetBounds(collection)).toEqual([2.1, 13.5, 2.1, 13.5]);
  });

  it("ne rend rien quand il n'y a rien à cadrer", () => {
    // Le composant garde alors la vue du style, plutôt que de cadrer le golfe
    // de Guinée — ce que produirait une emprise remplie de zéros.
    expect(fleetBounds({ type: 'FeatureCollection', features: [] })).toBeNull();
  });
});
