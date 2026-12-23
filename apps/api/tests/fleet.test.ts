// `GET /fleet/snapshot` (TASKS.md 3.1 et 3.9).
//
// Quatre familles de cas, celles que le critère de sortie impose : nominal,
// 401, 403, et — ici — cloisonnement. Il n'y a pas de 422 : la route n'accepte
// aucun paramètre, et c'est une propriété à conserver.
//
// Le calcul des statuts est éprouvé ici plutôt que dans un test de la fonction
// seule : ce qui compte pour un opérateur, c'est la couleur qui arrive dans la
// réponse, âges compris. Les seuils viennent de PRD.md §2 F2 (retard > 5 min,
// perdu > 20 min).

import type { FleetSnapshot, FleetVehicle } from '@sentinel/shared';
import request from 'supertest';
import type { Response } from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';

import { bodyOf, buildHarness, errorBody, CMD, NIA, TIL } from './helpers/build-app';
import type { Harness } from './helpers/build-app';
import { createFakeFleetRepository } from './helpers/fake-repositories';
import type { FakeLastPosition } from './helpers/fake-repositories';
import { NIAMEY_VEHICLE, NOW, OUT_OF_SERVICE_VEHICLE, TILLABERI_VEHICLE } from './helpers/fixtures';

const snapshotOf = (response: Response): FleetSnapshot => bodyOf(response);

const find = (response: Response, callSign: string): FleetVehicle | undefined =>
  snapshotOf(response).vehicles.find((vehicle) => vehicle.callSign === callSign);

/** Instant relatif à l'horloge du harnais, en minutes. */
const minutesAgo = (minutes: number): string =>
  new Date(Date.parse(NOW) - minutes * 60_000).toISOString();

const POSITIONS: FakeLastPosition[] = [
  {
    vehicleId: NIAMEY_VEHICLE.id,
    lat: 13.51,
    lon: 2.11,
    deviceTime: minutesAgo(1),
    serverTime: minutesAgo(1),
    speedKmh: 42.5,
    headingDeg: 270,
    batteryPct: 88,
    ignition: true,
  },
  {
    vehicleId: OUT_OF_SERVICE_VEHICLE.id,
    lat: 13.52,
    lon: 2.12,
    deviceTime: minutesAgo(120),
    serverTime: minutesAgo(120),
  },
  {
    vehicleId: TILLABERI_VEHICLE.id,
    lat: 14.21,
    lon: 1.45,
    deviceTime: minutesAgo(30),
    serverTime: minutesAgo(30),
  },
];

let harness: Harness;

beforeEach(() => {
  harness = buildHarness({
    decoyHash: 'sans objet : aucun test de ce fichier ne se connecte',
    users: [],
    fleet: createFakeFleetRepository(POSITIONS),
  });
});

async function snapshotAs(
  role: 'ADMIN' | 'COMMANDANT' | 'OPERATEUR' | 'ANALYSTE' | 'TERMINAL',
  unitId: string,
): Promise<Response> {
  const token = await harness.tokenFor({ role, unitId });

  return request(harness.app).get('/fleet/snapshot').set('Authorization', `Bearer ${token}`);
}

describe('GET /fleet/snapshot — accès', () => {
  it('refuse une requête sans jeton', async () => {
    const response = await request(harness.app).get('/fleet/snapshot');

    expect(response.status).toBe(401);
    expect(errorBody(response).code).toBe('UNAUTHENTICATED');
  });

  /**
   * PRD.md §1 : l'`ANALYSTE` a « l'historique et les exports uniquement. Pas de
   * temps réel ». L'instantané est du temps réel — c'est la position courante de
   * la flotte — donc il lui est fermé. Sans ce refus, la phrase du PRD ne
   * serait qu'une intention.
   */
  it("refuse l'analyste, qui n'a pas le temps réel", async () => {
    const response = await snapshotAs('ANALYSTE', CMD);

    expect(response.status).toBe(403);
    expect(errorBody(response).code).toBe('FORBIDDEN');
  });

  it('refuse un compte machine', async () => {
    const response = await snapshotAs('TERMINAL', NIA);

    expect(response.status).toBe(403);
  });

  it("ouvre la route à l'opérateur, au commandant et à l'administrateur", async () => {
    expect((await snapshotAs('OPERATEUR', NIA)).status).toBe(200);
    expect((await snapshotAs('COMMANDANT', CMD)).status).toBe(200);
    expect((await snapshotAs('ADMIN', CMD)).status).toBe(200);
  });
});

describe('GET /fleet/snapshot — cloisonnement par unité', () => {
  it('ne rend à Niamey que les véhicules de Niamey', async () => {
    const response = await snapshotAs('OPERATEUR', NIA);

    const units = new Set(snapshotOf(response).vehicles.map((vehicle) => vehicle.unitId));
    expect(units).toEqual(new Set([NIA]));
    expect(find(response, 'TIL-01')).toBeUndefined();
  });

  it('rend au commandant du groupement les trois unités', async () => {
    const response = await snapshotAs('COMMANDANT', CMD);

    const units = new Set(snapshotOf(response).vehicles.map((vehicle) => vehicle.unitId));
    expect(units).toEqual(new Set([CMD, NIA, TIL]));
  });

  it("ne laisse filtrer aucune position d'une autre unité", async () => {
    const response = await snapshotAs('OPERATEUR', TIL);

    for (const vehicle of snapshotOf(response).vehicles) {
      expect(vehicle.unitId).toBe(TIL);
    }
    expect(find(response, 'NIA-01')).toBeUndefined();
  });
});

describe('GET /fleet/snapshot — statuts et fraîcheur', () => {
  it('datera la réponse de son instant de référence', async () => {
    const response = await snapshotAs('COMMANDANT', CMD);

    expect(snapshotOf(response).generatedAt).toBe(NOW);
  });

  it('rend une trame récente en ligne, avec son âge', async () => {
    const vehicle = find(await snapshotAs('OPERATEUR', NIA), 'NIA-01');

    expect(vehicle?.status).toBe('EN_LIGNE');
    expect(vehicle?.lastPosition).toMatchObject({
      lat: 13.51,
      lon: 2.11,
      speedKmh: 42.5,
      headingDeg: 270,
      batteryPct: 88,
      ignition: true,
      ageMs: 60_000,
      receivedAgeMs: 60_000,
    });
  });

  it('passe en retard au-delà de cinq minutes, perdu au-delà de vingt', async () => {
    harness.setClock(new Date(Date.parse(NOW) + 6 * 60_000).toISOString());
    expect(find(await snapshotAs('OPERATEUR', NIA), 'NIA-01')?.status).toBe('RETARD');

    harness.setClock(new Date(Date.parse(NOW) + 21 * 60_000).toISOString());
    expect(find(await snapshotAs('OPERATEUR', NIA), 'NIA-01')?.status).toBe('PERDU');
  });

  /**
   * Un véhicule retiré du service est gris, pas rouge : il n'émet plus, et
   * l'afficher comme une liaison perdue appellerait une réaction là où il n'y a
   * rien à faire.
   */
  it('rend un véhicule hors service en panne, quel que soit son âge', async () => {
    const vehicle = find(await snapshotAs('OPERATEUR', NIA), 'NIA-02');

    expect(vehicle?.isActive).toBe(false);
    expect(vehicle?.status).toBe('PANNE');
    // La position reste renvoyée : la dernière position connue d'un véhicule
    // hors service est ce qui permet d'aller le chercher.
    expect(vehicle?.lastPosition?.ageMs).toBe(120 * 60_000);
  });

  /**
   * Un véhicule dont aucune trame n'est jamais arrivée doit rester dans la
   * liste. Le faire disparaître de la carte serait le pire des affichages : ni
   * présent, ni signalé absent.
   */
  it('garde un véhicule sans aucune position, en le déclarant perdu', async () => {
    const response = await snapshotAs('COMMANDANT', CMD);
    const vehicle = find(response, 'CMD-01');

    expect(vehicle).toBeDefined();
    expect(vehicle?.lastPosition).toBeNull();
    expect(vehicle?.status).toBe('PERDU');
  });

  /**
   * Le scénario `rafale-differee` : des points vieux de 30 min
   * arrivent d'un coup. La position est ancienne, sa réception est fraîche — et
   * l'opérateur doit pouvoir lire les deux, sans quoi il prend une trace
   * rattrapée pour un véhicule immobile.
   */
  it('distingue âge de la position et âge de la réception', async () => {
    harness = buildHarness({
      decoyHash: 'sans objet',
      users: [],
      fleet: createFakeFleetRepository([
        {
          vehicleId: NIAMEY_VEHICLE.id,
          lat: 13.5,
          lon: 2.1,
          deviceTime: minutesAgo(30),
          serverTime: minutesAgo(0),
        },
      ]),
    });

    const vehicle = find(await snapshotAs('OPERATEUR', NIA), 'NIA-01');

    expect(vehicle?.lastPosition?.ageMs).toBe(30 * 60_000);
    expect(vehicle?.lastPosition?.receivedAgeMs).toBe(0);
    // Le statut suit l'âge de la position, pas celui de la réception : la
    // dernière position connue a bien une demi-heure.
    expect(vehicle?.status).toBe('PERDU');
  });
});
