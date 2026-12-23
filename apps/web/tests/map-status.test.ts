import { VEHICLE_LOST_AFTER_MS, VEHICLE_STALE_AFTER_MS, VEHICLE_STATUSES } from '@sentinel/shared';
import type { FleetVehicle } from '@sentinel/shared';
import { describe, expect, it } from 'vitest';

import {
  STATUS_COLORS,
  STATUS_LABELS,
  STATUS_PRIORITY,
  ageAt,
  allIcons,
  iconFor,
  statusAt,
} from '../lib/map/status';

const MINUTE = 60_000;

function vehicle(overrides: {
  ageMs?: number | null;
  isActive?: boolean;
  headingDeg?: number | null;
}): FleetVehicle {
  const ageMs = overrides.ageMs;

  return {
    vehicleId: '11111111-1111-4111-8111-111111111111',
    callSign: 'NIA-01',
    type: 'LEGER',
    unitId: '22222222-2222-4222-8222-222222222222',
    maxSpeedKmh: 110,
    isActive: overrides.isActive ?? true,
    status: 'EN_LIGNE',
    lastPosition:
      ageMs === null || ageMs === undefined
        ? null
        : {
            lat: 13.51,
            lon: 2.11,
            deviceTime: '2026-08-29T10:00:00.000Z',
            serverTime: '2026-08-29T10:00:01.000Z',
            ageMs,
            receivedAgeMs: ageMs,
            speedKmh: 42,
            headingDeg: overrides.headingDeg ?? 90,
            batteryPct: 80,
            ignition: true,
          },
  };
}

describe('vieillissement local', () => {
  it("ajoute le temps écoulé à l'âge rendu par le serveur", () => {
    expect(ageAt(vehicle({ ageMs: 30_000 }), 90_000)).toBe(120_000);
  });

  it('ne rajeunit jamais une position', () => {
    // Une horloge qui recule — mise à l'heure, veille de la machine — ne doit
    // pas faire repasser un marqueur au vert.
    expect(ageAt(vehicle({ ageMs: 30_000 }), -60_000)).toBe(30_000);
  });

  it('rend un âge inconnu pour un véhicule jamais vu', () => {
    expect(ageAt(vehicle({ ageMs: null }), 10_000)).toBeNull();
  });

  it('fait basculer le statut sans nouvelle réponse du serveur', () => {
    // Le cœur de la tâche : quatre minutes au moment de l'instantané, six
    // minutes deux minutes plus tard. Le serveur n'a rien dit entre-temps.
    const v = vehicle({ ageMs: 4 * MINUTE });

    expect(statusAt(v, 0)).toBe('EN_LIGNE');
    expect(statusAt(v, 2 * MINUTE)).toBe('RETARD');
    expect(statusAt(v, 20 * MINUTE)).toBe('PERDU');
  });

  it('respecte exactement les seuils partagés', () => {
    // Strictement au seuil, le statut n'a pas encore basculé : `vehicleStatus`
    // compare avec `>`. La légende annonce « plus de 5 min », et les deux
    // doivent dire la même chose.
    const v = vehicle({ ageMs: 0 });

    expect(statusAt(v, VEHICLE_STALE_AFTER_MS)).toBe('EN_LIGNE');
    expect(statusAt(v, VEHICLE_STALE_AFTER_MS + 1)).toBe('RETARD');
    expect(statusAt(v, VEHICLE_LOST_AFTER_MS)).toBe('RETARD');
    expect(statusAt(v, VEHICLE_LOST_AFTER_MS + 1)).toBe('PERDU');
  });

  it('laisse un véhicule hors service en PANNE, quel que soit son âge', () => {
    // Le afficher en rouge « liaison perdue » appellerait une réaction là où
    // il n'y a rien à faire.
    const v = vehicle({ ageMs: 3 * 60 * MINUTE, isActive: false });
    expect(statusAt(v, 0)).toBe('PANNE');
    expect(statusAt(v, 10 * 60 * MINUTE)).toBe('PANNE');
  });
});

describe('palette et images', () => {
  it('couvre les quatre statuts, sans oubli ni surplus', () => {
    // Un statut ajouté à `@sentinel/shared` sans couleur ni libellé ici
    // laisserait des marqueurs invisibles ; le test le refuse.
    expect(Object.keys(STATUS_COLORS).sort()).toEqual([...VEHICLE_STATUSES].sort());
    expect(Object.keys(STATUS_LABELS).sort()).toEqual([...VEHICLE_STATUSES].sort());
    expect([...STATUS_PRIORITY].sort()).toEqual([...VEHICLE_STATUSES].sort());
  });

  it('place le pire statut en tête de priorité', () => {
    // C'est cet ordre qui colore un amas : un véhicule en liaison perdue ne
    // doit pas disparaître derrière onze véhicules verts.
    expect(STATUS_PRIORITY[0]).toBe('PERDU');
    expect(STATUS_PRIORITY[1]).toBe('RETARD');
    // `PANNE` en dernier, après `EN_LIGNE` : un amas où roulent des véhicules
    // n'a pas à s'afficher en gris.
    expect(STATUS_PRIORITY[STATUS_PRIORITY.length - 1]).toBe('PANNE');
  });

  it('distingue le marqueur avec cap de celui sans cap', () => {
    expect(iconFor('EN_LIGNE', true)).toBe('vehicule-en_ligne-cap');
    expect(iconFor('EN_LIGNE', false)).toBe('vehicule-en_ligne');
  });

  it('déclare deux images par statut, toutes distinctes', () => {
    const icons = allIcons();
    expect(icons).toHaveLength(VEHICLE_STATUSES.length * 2);
    expect(new Set(icons.map((icon) => icon.id)).size).toBe(icons.length);
  });
});
