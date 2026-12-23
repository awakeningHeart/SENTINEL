// Le moteur : construction de la flotte et avance du temps.
//
// Aucun réseau, aucune minuterie — le temps est un paramètre. C'est ce qui
// permet de rejouer dix minutes de course dans un test en quelques
// millisecondes, et de constituer d'avance la demi-heure d'historique du
// scénario `rafale-differee`.

import { createRandom } from './geo';
import { materialize, ROUTES } from './routes';
import { BURST_HISTORY_MS } from './scenarios';
import type { Scenario } from './scenarios';
import type { DeviceCredential } from './devices';
import { advance, createVehicle, sample } from './vehicle';
import type { Vehicle, WireFrame } from './vehicle';

export type SimulationOptions = {
  devices: DeviceCredential[];
  scenario: Scenario;
  center: { lat: number; lon: number };
  intervalMinMs: number;
  intervalMaxMs: number;
  noiseM: number;
  seed: number;
  /** Heure murale du départ : les `deviceTime` en découlent. */
  startedAt: Date;
};

export type Simulation = {
  readonly vehicles: Vehicle[];
  /** Avance le temps simulé et remplit les files locales. */
  step(elapsedMs: number, deltaMs: number): void;
  /** Véhicules en ligne ayant quelque chose à envoyer. */
  ready(): Vehicle[];
};

/** Mélange en place (Fisher-Yates), avec le tirage déterministe du simulateur. */
function shuffle<T>(items: T[], random: () => number): void {
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const a = items[i] as T;
    const b = items[j] as T;
    items[i] = b;
    items[j] = a;
  }
}

export function createSimulation(options: SimulationOptions): Simulation {
  const random = createRandom(options.seed);
  const { intervalMinMs, intervalMaxMs } = options;

  const nextInterval = (): number =>
    intervalMinMs + Math.floor(random() * (intervalMaxMs - intervalMinMs + 1));

  const vehicles = options.devices.map((device, index) => {
    const route = ROUTES[index % ROUTES.length];
    if (route === undefined) throw new Error('aucun itinéraire défini');

    const waypoints = materialize(route, options.center);
    const vehicle = createVehicle({
      callSign: device.callSign,
      deviceKey: device.key,
      keyPrefix: device.prefix,
      waypoints,
      // Chaque véhicule roule un peu différemment, sinon deux véhicules d'un
      // même itinéraire resteraient superposés toute la course.
      cruiseKmh: Math.round(route.cruiseKmh * (0.85 + random() * 0.3)),
      batteryPct: 70 + random() * 30,
      random,
    });

    // Décalage de départ : sans lui, douze terminaux émettraient à la même
    // seconde et le service verrait un pic périodique parfaitement irréaliste.
    vehicle.nextEmissionAt = Math.floor(random() * intervalMaxMs);

    // Positions de départ étalées le long de l'itinéraire.
    advance(vehicle, index * 90_000);

    return vehicle;
  });

  const [first] = vehicles;
  if (first !== undefined) options.scenario.setup?.(first);

  // `rafale-differee` : le véhicule a déjà roulé une demi-heure sans liaison.
  // Cet historique est constitué ici, avant le départ, et daté dans le passé.
  if (first !== undefined && options.scenario.name === 'rafale-differee') {
    let offset = -BURST_HISTORY_MS;

    while (offset < 0) {
      // La trame est datée *avant* l'avance : sans quoi le dernier tour
      // produirait un horodatage postérieur au départ de la course.
      const deviceTime = new Date(options.startedAt.getTime() + offset);
      first.outbox.push(sample(first, deviceTime, { noiseM: options.noiseM, random }));

      const step = nextInterval();
      advance(first, Math.min(step, -offset));
      offset += step;
    }

    // Hors ordre, comme le ferait un terminal qui vide sa mémoire sans se
    // soucier de la chronologie. C'est le cœur de ce que le scénario éprouve.
    shuffle(first.outbox, random);
  }

  return {
    vehicles,

    step(elapsedMs: number, deltaMs: number): void {
      for (const vehicle of vehicles) {
        if (vehicle === first) options.scenario.tick?.(vehicle, elapsedMs);

        advance(vehicle, deltaMs);

        // `while` et non `if` : un pas de temps plus long que l'intervalle
        // d'émission doit produire toutes les trames dues, pas une seule.
        while (vehicle.nextEmissionAt <= elapsedMs) {
          const deviceTime = new Date(options.startedAt.getTime() + vehicle.nextEmissionAt);
          vehicle.outbox.push(sample(vehicle, deviceTime, { noiseM: options.noiseM, random }));
          vehicle.nextEmissionAt += nextInterval();
        }
      }
    },

    ready(): Vehicle[] {
      return vehicles.filter((vehicle) => vehicle.online && vehicle.outbox.length > 0);
    },
  };
}

export type { WireFrame };
