import { createPositionFrameSchema } from '@sentinel/shared';
import { describe, expect, it } from 'vitest';

import type { DeviceCredential } from '../src/devices';
import { distanceM } from '../src/geo';
import { getScenario } from '../src/scenarios';
import type { ScenarioName } from '../src/scenarios';
import { createSimulation } from '../src/simulation';
import type { Simulation } from '../src/simulation';
import type { WireFrame } from '../src/vehicle';

const CENTER = { lat: 13.51, lon: 2.11 };
const STARTED_AT = new Date('2026-08-12T09:00:00.000Z');
const TICK_MS = 1_000;

/** Zone `AUTORISEE` posée par le seed, que le scénario `sortie-de-zone` doit franchir. */
const ZONE = { minLat: 13.42, maxLat: 13.62, minLon: 2.0, maxLon: 2.28 };

function devices(count: number): DeviceCredential[] {
  return Array.from({ length: count }, (_, index) => ({
    serial: `SNT-${String(index + 1).padStart(4, '0')}`,
    callSign: `SIM-${String(index + 1).padStart(2, '0')}`,
    prefix: `pref${String(index).padStart(4, '0')}`,
    key: `cle-de-test-${String(index)}-aaaaaaaaaaaaaaaaaaaaaaaaaaa`,
  }));
}

function build(scenario: ScenarioName, count = 4): Simulation {
  return createSimulation({
    devices: devices(count),
    scenario: getScenario(scenario),
    center: CENTER,
    intervalMinMs: 10_000,
    intervalMaxMs: 60_000,
    noiseM: 5,
    seed: 424242,
    startedAt: STARTED_AT,
  });
}

/**
 * Rejoue une course, en vidant les files comme le ferait le réseau. Renvoie
 * tout ce qui est parti, par véhicule.
 */
function run(simulation: Simulation, minutes: number): Map<string, WireFrame[]> {
  const sent = new Map<string, WireFrame[]>();

  for (let elapsed = 0; elapsed < minutes * 60_000; elapsed += TICK_MS) {
    simulation.step(elapsed, TICK_MS);

    for (const vehicle of simulation.ready()) {
      const already = sent.get(vehicle.callSign) ?? [];
      already.push(...vehicle.outbox);
      sent.set(vehicle.callSign, already);
      vehicle.outbox.length = 0;
    }
  }

  return sent;
}

describe('flotte nominale', () => {
  it('fait émettre tous les véhicules', () => {
    const sent = run(build('nominal', 6), 10);

    expect(sent.size).toBe(6);
    for (const [callSign, frames] of sent) {
      // 10 min à une trame toutes les 10–60 s : au moins une dizaine.
      expect(frames.length, callSign).toBeGreaterThan(9);
    }
  });

  /**
   * La garantie qui compte : le simulateur ne doit produire que des trames que
   * l'ingestion accepte. Sinon il éprouve la validation au lieu du système.
   */
  it("n'émet que des trames valides au regard du schéma partagé", () => {
    const schema = createPositionFrameSchema({
      now: () => new Date(STARTED_AT.getTime() + 600_000),
    });
    const sent = run(build('nominal', 6), 10);

    for (const frames of sent.values()) {
      for (const frame of frames) {
        const parsed = schema.safeParse(frame);
        expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
      }
    }
  });

  it('reste dans la zone autorisée du seed', () => {
    const sent = run(build('nominal', 8), 10);

    for (const [callSign, frames] of sent) {
      for (const frame of frames) {
        expect(frame.lat, callSign).toBeGreaterThan(ZONE.minLat);
        expect(frame.lat, callSign).toBeLessThan(ZONE.maxLat);
        expect(frame.lon, callSign).toBeGreaterThan(ZONE.minLon);
        expect(frame.lon, callSign).toBeLessThan(ZONE.maxLon);
      }
    }
  });

  it('numérote les trames sans trou, par terminal', () => {
    const sent = run(build('nominal', 4), 5);

    for (const [callSign, frames] of sent) {
      const seqs = frames.map((frame) => frame.seq).sort((a, b) => a - b);
      expect(seqs, callSign).toEqual(Array.from({ length: seqs.length }, (_, i) => i + 1));
    }
  });

  /** Douze terminaux qui émettent à la même seconde ne ressemblent à rien. */
  it('étale les émissions dans le temps', () => {
    const simulation = build('nominal', 12);
    const premiers = new Set<number>();

    for (let elapsed = 0; elapsed < 60_000; elapsed += TICK_MS) {
      simulation.step(elapsed, TICK_MS);
      for (const vehicle of simulation.ready()) {
        premiers.add(elapsed);
        vehicle.outbox.length = 0;
      }
    }

    expect(premiers.size).toBeGreaterThan(4);
  });

  /** À graine égale, la course doit être rejouable au point près. */
  it('rejoue une course identique à graine identique', () => {
    const première = run(build('nominal', 4), 3);
    const seconde = run(build('nominal', 4), 3);

    expect(seconde).toEqual(première);
  });
});

describe('perte-comm', () => {
  it('fait taire le premier véhicule après une minute, sans toucher aux autres', () => {
    const simulation = build('perte-comm', 4);
    const sent = run(simulation, 10);
    const [muet, ...autres] = simulation.vehicles;

    const dernière = sent.get(muet?.callSign ?? '')?.at(-1);
    expect(dernière).toBeDefined();
    // Rien n'est parti après la coupure.
    expect(new Date(dernière?.deviceTime ?? 0).getTime() - STARTED_AT.getTime()).toBeLessThan(
      65_000,
    );

    for (const vehicle of autres) {
      expect(sent.get(vehicle.callSign)?.length ?? 0).toBeGreaterThan(9);
    }
  });

  /** Le terminal roule et mesure toujours : ses trames s'empilent dans sa file. */
  it('accumule les trames non transmises plutôt que de les perdre', () => {
    const simulation = build('perte-comm', 4);
    run(simulation, 10);

    expect(simulation.vehicles[0]?.outbox.length ?? 0).toBeGreaterThan(5);
  });
});

describe('immobilisation', () => {
  it("arrête le premier véhicule sans qu'il cesse d'émettre", () => {
    const simulation = build('immobilisation', 4);
    const sent = run(simulation, 10);
    const frames = sent.get(simulation.vehicles[0]?.callSign ?? '') ?? [];
    const tardives = frames.filter(
      (frame) => new Date(frame.deviceTime).getTime() - STARTED_AT.getTime() > 120_000,
    );

    expect(tardives.length).toBeGreaterThan(3);
    for (const frame of tardives) {
      expect(frame.speedKmh).toBe(0);
      // Contact coupé : c'est ce qui distingue un arrêt d'une panne de liaison.
      expect(frame.ignition).toBe(false);
    }
  });

  it('laisse le véhicule immobile', () => {
    const simulation = build('immobilisation', 4);
    const sent = run(simulation, 10);
    const frames = (sent.get(simulation.vehicles[0]?.callSign ?? '') ?? []).slice(-5);
    const [premier] = frames;

    for (const frame of frames) {
      // Seul le bruit GPS sépare encore deux mesures.
      expect(distanceM(premier as { lat: number; lon: number }, frame)).toBeLessThan(11);
    }
  });
});

describe('sortie-de-zone', () => {
  it('fait franchir la zone autorisée au premier véhicule seulement', () => {
    const simulation = build('sortie-de-zone', 4);
    const sent = run(simulation, 10);
    const [fugitif, ...autres] = simulation.vehicles;

    const frames = sent.get(fugitif?.callSign ?? '') ?? [];
    expect(frames.some((frame) => frame.lon < ZONE.minLon)).toBe(true);

    for (const vehicle of autres) {
      for (const frame of sent.get(vehicle.callSign) ?? []) {
        expect(frame.lon, vehicle.callSign).toBeGreaterThan(ZONE.minLon);
      }
    }
  });

  /** Un franchissement franc, que le bruit GPS ne saurait expliquer. */
  it('sort largement, pas du bout du pare-chocs', () => {
    const sent = run(build('sortie-de-zone', 4), 10);
    const frames = sent.get('SIM-01') ?? [];
    const dernière = frames.at(-1);

    expect(ZONE.minLon - (dernière?.lon ?? 0)).toBeGreaterThan(0.01);
  });
});

describe('batterie-faible', () => {
  it('fait passer le premier véhicule sous 20 % en une dizaine de minutes', () => {
    const sent = run(build('batterie-faible', 4), 10);
    const frames = sent.get('SIM-01') ?? [];

    expect(frames.at(0)?.batteryPct).toBeGreaterThan(20);
    expect(frames.at(-1)?.batteryPct).toBeLessThan(20);
  });

  it('laisse les autres véhicules chargés', () => {
    const sent = run(build('batterie-faible', 4), 10);

    for (const callSign of ['SIM-02', 'SIM-03', 'SIM-04']) {
      expect(sent.get(callSign)?.at(-1)?.batteryPct, callSign).toBeGreaterThan(50);
    }
  });
});

describe('rafale-differee', () => {
  it("constitue une demi-heure d'historique avant le départ", () => {
    const simulation = build('rafale-differee', 4);
    const [premier] = simulation.vehicles;
    const dates = (premier?.outbox ?? []).map((frame) => new Date(frame.deviceTime).getTime());

    expect(dates.length).toBeGreaterThan(25);
    expect(Math.min(...dates)).toBeLessThanOrEqual(STARTED_AT.getTime() - 25 * 60_000);
    expect(Math.max(...dates)).toBeLessThan(STARTED_AT.getTime());
  });

  /** C'est le cœur de ce que le scénario éprouve : l'ingestion doit l'absorber. */
  it('remonte cet historique hors ordre', () => {
    const simulation = build('rafale-differee', 4);
    const dates = (simulation.vehicles[0]?.outbox ?? []).map((frame) =>
      new Date(frame.deviceTime).getTime(),
    );
    const triées = [...dates].sort((a, b) => a - b);

    expect(dates).not.toEqual(triées);
  });

  it('ne transmet rien avant la reconnexion, puis tout en une fois', () => {
    const simulation = build('rafale-differee', 4);
    const [premier] = simulation.vehicles;
    let rafale = 0;

    for (let elapsed = 0; elapsed < 10 * 60_000; elapsed += TICK_MS) {
      simulation.step(elapsed, TICK_MS);

      const prêts = simulation.ready();
      const enRafale = prêts.find((vehicle) => vehicle === premier);

      if (enRafale && rafale === 0) {
        rafale = enRafale.outbox.length;
        // Une seule requête emporte toute la mémoire du terminal.
        expect(elapsed).toBeGreaterThanOrEqual(60_000);
      }

      for (const vehicle of prêts) vehicle.outbox.length = 0;
    }

    expect(rafale).toBeGreaterThan(25);
  });

  /** Une trame de plus de 48 h serait refusée par l'ingestion (PRD.md §2 F1). */
  it('reste dans la fenêtre de fraîcheur acceptée', () => {
    const schema = createPositionFrameSchema({ now: () => STARTED_AT });
    const simulation = build('rafale-differee', 4);

    for (const frame of simulation.vehicles[0]?.outbox ?? []) {
      expect(schema.safeParse(frame).success).toBe(true);
    }
  });
});
