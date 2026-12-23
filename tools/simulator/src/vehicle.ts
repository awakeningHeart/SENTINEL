// Terminal simulé : un véhicule qui roule et qui émet.
//
// L'état est mutable et le temps avance par pas explicites (`advance`), plutôt
// que par minuteries internes : c'est ce qui rend une demi-heure de trajet
// rejouable en quelques millisecondes dans un test, et une rafale différée
// constructible d'avance.

import { bearingDeg, distanceM, jitter, move } from './geo';
import type { Point } from './geo';

/** Trame telle qu'elle part sur le réseau : `deviceTime` en ISO 8601 UTC. */
export type WireFrame = {
  deviceTime: string;
  lat: number;
  lon: number;
  speedKmh: number;
  headingDeg: number;
  hdop: number;
  batteryPct: number;
  ignition: boolean;
  seq: number;
};

export type Vehicle = {
  readonly callSign: string;
  readonly deviceKey: string;
  readonly keyPrefix: string;

  /** Itinéraire développé en points absolus, parcouru en boucle. */
  readonly waypoints: Point[];
  position: Point;
  /** Index du point vers lequel le véhicule se dirige. */
  target: number;

  /** Vitesse de croisière ; mise à zéro par le scénario `immobilisation`. */
  cruiseKmh: number;
  /**
   * Cap imposé, qui court-circuite l'itinéraire. Employé par
   * `sortie-de-zone` : le véhicule quitte sa boucle et s'en va tout droit.
   */
  escapeBearing: number | null;

  batteryPct: number;
  /** Décharge en points de pourcentage par heure. */
  batteryDrainPerHour: number;

  seq: number;
  /** Instant de la prochaine émission, en millisecondes de temps simulé. */
  nextEmissionAt: number;

  /**
   * File d'attente locale du terminal. Une trame y reste tant qu'elle n'a pas
   * été acceptée : c'est ce qui produit les lots, les remontées différées et,
   * après un échec réseau, les rejeux que l'ingestion doit dédoublonner.
   */
  outbox: WireFrame[];
  /** Faux pendant une coupure : le terminal roule et mesure, mais n'émet plus. */
  online: boolean;
};

export type VehicleOptions = {
  callSign: string;
  deviceKey: string;
  keyPrefix: string;
  waypoints: Point[];
  cruiseKmh: number;
  batteryPct: number;
  random: () => number;
};

export function createVehicle(options: VehicleOptions): Vehicle {
  const [start] = options.waypoints;
  if (start === undefined) throw new Error(`itinéraire vide pour ${options.callSign}`);

  return {
    callSign: options.callSign,
    deviceKey: options.deviceKey,
    keyPrefix: options.keyPrefix,
    waypoints: options.waypoints,
    position: start,
    target: 1 % options.waypoints.length,
    cruiseKmh: options.cruiseKmh,
    escapeBearing: null,
    batteryPct: options.batteryPct,
    // Une décharge lente : sur dix minutes, la batterie ne doit pas devenir
    // l'événement principal d'un scénario nominal.
    batteryDrainPerHour: 1.5 + options.random(),
    seq: 0,
    nextEmissionAt: 0,
    outbox: [],
    online: true,
  };
}

/** Cap suivi à cet instant : celui imposé, sinon celui du prochain point. */
export function currentBearing(vehicle: Vehicle): number {
  if (vehicle.escapeBearing !== null) return vehicle.escapeBearing;

  const target = vehicle.waypoints[vehicle.target];
  if (target === undefined) return 0;

  return bearingDeg(vehicle.position, target);
}

/**
 * Avance le véhicule de `elapsedMs` de temps simulé.
 *
 * Le déplacement suit l'itinéraire point à point ; un dépassement en fin de
 * segment n'est pas perdu, il est reporté sur le suivant — sinon un pas de
 * temps un peu long ferait « rater » les virages serrés.
 */
export function advance(vehicle: Vehicle, elapsedMs: number): void {
  const hours = elapsedMs / 3_600_000;
  vehicle.batteryPct = Math.max(0, vehicle.batteryPct - vehicle.batteryDrainPerHour * hours);

  let remaining = (vehicle.cruiseKmh * 1_000 * elapsedMs) / 3_600_000;
  if (remaining <= 0) return;

  if (vehicle.escapeBearing !== null) {
    vehicle.position = move(vehicle.position, vehicle.escapeBearing, remaining);
    return;
  }

  // Borne de sécurité : un itinéraire dégénéré ne doit pas boucler sans fin.
  let guard = vehicle.waypoints.length * 4;

  while (remaining > 0 && guard > 0) {
    const target = vehicle.waypoints[vehicle.target];
    if (target === undefined) return;

    const toTarget = distanceM(vehicle.position, target);

    if (toTarget > remaining) {
      vehicle.position = move(vehicle.position, bearingDeg(vehicle.position, target), remaining);
      return;
    }

    vehicle.position = target;
    vehicle.target = (vehicle.target + 1) % vehicle.waypoints.length;
    remaining -= toTarget;
    guard -= 1;
  }
}

/**
 * Produit la trame correspondant à l'état courant.
 *
 * Le bruit GPS (±5 m par défaut) est appliqué ici et non au déplacement : le
 * véhicule suit sa route exactement, c'est la *mesure* qui est imprécise. Le
 * bruit ne doit pas s'accumuler dans la trajectoire.
 */
export function sample(
  vehicle: Vehicle,
  deviceTime: Date,
  options: { noiseM: number; random: () => number },
): WireFrame {
  const measured = jitter(vehicle.position, options.noiseM, options.random);
  vehicle.seq += 1;

  return {
    deviceTime: deviceTime.toISOString(),
    // Six décimales : environ 11 cm, bien au-delà de ce qu'un GPS civil
    // discerne. Au-delà, on transmettrait des chiffres qui ne veulent rien dire.
    lat: Number(measured.lat.toFixed(6)),
    lon: Number(measured.lon.toFixed(6)),
    speedKmh: Number(vehicle.cruiseKmh.toFixed(1)),
    headingDeg: currentBearing(vehicle),
    hdop: Number((0.8 + options.random() * 1.2).toFixed(1)),
    batteryPct: Math.round(vehicle.batteryPct),
    // Contact coupé à l'arrêt : c'est ce que distingue une immobilisation
    // d'une panne de liaison.
    ignition: vehicle.cruiseKmh > 0,
    seq: vehicle.seq,
  };
}
