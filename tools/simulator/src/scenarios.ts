// Les six scénarios attendus du simulateur.
//
// Chacun s'applique au **premier véhicule** de la flotte ; les autres roulent
// nominalement. Une flotte entière qui déraille ne prouve rien : c'est le
// contraste qui montre que l'anomalie est détectée, et qu'elle l'est pour le
// bon véhicule.
//
// Un scénario est une fonction pure du temps écoulé vers l'état du véhicule.
// Aucun accès au réseau, aucune minuterie : il se vérifie en rejouant dix
// minutes de simulation en quelques millisecondes.

import type { Vehicle } from './vehicle';

export const SCENARIO_NAMES = [
  'nominal',
  'perte-comm',
  'immobilisation',
  'sortie-de-zone',
  'batterie-faible',
  'rafale-differee',
] as const;

export type ScenarioName = (typeof SCENARIO_NAMES)[number];

export type Scenario = {
  readonly name: ScenarioName;
  /** Ce que l'opérateur doit voir : affiché au lancement et en fin de course. */
  readonly expectation: string;
  /** Réglages posés une fois, à la construction de la flotte. */
  readonly setup?: (vehicle: Vehicle) => void;
  /** Appliqué à chaque pas, avec le temps écoulé depuis le départ. */
  readonly tick?: (vehicle: Vehicle, elapsedMs: number) => void;
};

/** Le désordre s'installe après une minute : le régime nominal doit d'abord s'établir. */
const ONSET_MS = 60_000;

const SCENARIOS: Record<ScenarioName, Scenario> = {
  nominal: {
    name: 'nominal',
    expectation: 'toute la flotte émet régulièrement, aucune alerte attendue',
  },

  'perte-comm': {
    name: 'perte-comm',
    expectation:
      "le premier véhicule cesse d'émettre après 1 min et ne revient pas — alerte PERTE_COMM après 20 min",
    tick: (vehicle, elapsedMs) => {
      // Le terminal continue de rouler et d'horodater : ses trames s'empilent
      // dans sa file locale. Vu du poste de commandement, il s'est tu.
      if (elapsedMs >= ONSET_MS) vehicle.online = false;
    },
  },

  immobilisation: {
    name: 'immobilisation',
    expectation:
      "le premier véhicule s'arrête après 1 min et continue d'émettre — alerte IMMOBILISATION après 30 min",
    tick: (vehicle, elapsedMs) => {
      if (elapsedMs >= ONSET_MS) vehicle.cruiseKmh = 0;
    },
  },

  'sortie-de-zone': {
    name: 'sortie-de-zone',
    expectation:
      'le premier véhicule quitte sa boucle après 1 min, plein ouest, et franchit la zone AUTORISEE du seed',
    tick: (vehicle, elapsedMs) => {
      if (elapsedMs < ONSET_MS) return;

      // Plein ouest : c'est la bordure la plus proche de l'itinéraire de
      // départ (2.00 E, à environ 8 km). Vers l'est il faudrait parcourir
      // 22 km, que dix minutes de course ne suffisent pas à couvrir — le
      // scénario ne prouverait alors rien.
      vehicle.escapeBearing = 270;
      // Allure soutenue, mais sous le seuil du type `LEGER` : le scénario doit
      // déclencher SORTIE_DE_ZONE, pas EXCES_VITESSE par ricochet.
      vehicle.cruiseKmh = 90;
    },
  },

  'batterie-faible': {
    name: 'batterie-faible',
    expectation: 'le premier véhicule passe sous 20 % de batterie en 5 min environ',
    setup: (vehicle) => {
      vehicle.batteryPct = 28;
      // Assez rapide pour franchir le seuil pendant une course de dix minutes,
      // assez lent pour que le franchissement soit un événement daté et non
      // une chute instantanée.
      vehicle.batteryDrainPerHour = 90;
    },
  },

  'rafale-differee': {
    name: 'rafale-differee',
    expectation:
      'le premier véhicule remonte 30 min de points accumulés hors ligne, en une fois et hors ordre, après 1 min',
    setup: (vehicle) => {
      // La file est pré-remplie par la construction de la flotte : le véhicule
      // part hors ligne, ayant déjà roulé une demi-heure sans liaison.
      vehicle.online = false;
    },
    tick: (vehicle, elapsedMs) => {
      if (elapsedMs >= ONSET_MS) vehicle.online = true;
    },
  },
};

export function getScenario(name: ScenarioName): Scenario {
  return SCENARIOS[name];
}

/**
 * Durée d'historique qu'accumule un terminal hors ligne avant de tout renvoyer
 *.
 *
 * Ces trente minutes sont constituées **avant** le départ de la course, et non
 * attendues pendant : le critère de sortie de la phase 1 est une course de dix
 * minutes, où l'on ne verrait jamais la rafale autrement.
 */
export const BURST_HISTORY_MS = 30 * 60 * 1_000;
