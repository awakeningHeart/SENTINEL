// Moteur d'alertes (TASKS.md phase 5).
//
// Il fait trois choses, et pas une de plus :
//
//   1. **choisir la configuration** applicable à chaque couple véhicule × règle ;
//   2. **appeler les règles**, qui décident ;
//   3. **persister et diffuser** ce qu'elles décident, une fois.
//
// Ce qu'il ne fait pas : juger. Aucune condition d'alerte n'est écrite ici — ni
// un seuil, ni une distance, ni une durée. Elles sont toutes dans
// `@sentinel/shared/rules`, en fonctions pures, avec leurs tests. Un moteur qui
// « corrigerait » une décision de règle rendrait ces tests menteurs.
//
// ## Deux cadences, deux raisons
//
// Les règles à la position sont regroupées comme le sont les diffusions
// (`position-feed.ts`) : un véhicule qui émet trois trames en 500 ms est évalué
// une fois. Sans ce regroupement, le coût du moteur suivrait le débit de trames
// au lieu de suivre la taille de la flotte — sur 200 véhicules à une trame
// toutes les dix secondes, vingt évaluations par seconde là où deux suffisent.
//
// Les règles par absence tournent au balayage périodique (pg-boss, 60 s) : rien
// ne les réveillerait, puisque leur déclencheur est justement qu'il n'arrive
// rien.
//
// ## Précédence des règles enregistrées
//
// PRD.md §2 F5 donne un « paramètre défaut » à chaque règle : les défauts
// s'appliquent **sans configuration préalable**. Une console où aucune alerte ne
// partirait tant qu'un administrateur n'a pas créé sept lignes serait un mauvais
// défaut, et personne ne s'apercevrait de l'oubli avant l'incident.
//
// Une ligne `alert_rules` **surcharge** donc, elle n'autorise pas :
//
//   1. règle portant sur ce véhicule ;
//   2. sinon, règle portant sur son unité — ou sur une unité au-dessus, la plus
//      proche l'emportant ;
//   3. sinon, règle globale ;
//   4. sinon, valeurs par défaut du registre, règle active.
//
// Désactiver une surveillance consiste donc à enregistrer une règle
// `isEnabled: false`, ce que le CRUD de la tâche 3.7 sait déjà faire.

import { POSITION_RULES, TICK_RULES } from '@sentinel/shared';
import type {
  AlertDecision,
  AlertType,
  RegisteredRule,
  VehicleIdentity,
  VehicleState,
  VehicleTrack,
} from '@sentinel/shared';

import type { EvaluationRepository, RuleConfig } from './evaluation-repository';
import type { AlertRow } from './repository';

/**
 * Cadence de regroupement des évaluations à la position.
 *
 * Alignée sur celle de la diffusion : les deux consomment le même flux, et deux
 * périodes différentes n'auraient produit qu'une désynchronisation entre le
 * moment où un marqueur bouge et celui où l'alerte correspondante s'ouvre.
 */
export const ALERT_EVALUATION_INTERVAL_MS = 500;

export type AlertEngine = {
  /** Signale qu'un véhicule a émis : il sera évalué au prochain regroupement. */
  accept(vehicleId: string): void;
  /** Évalue immédiatement les véhicules en attente. Appelée par la minuterie. */
  flush(): Promise<void>;
  /** Balayage périodique des règles par absence (TASKS.md 5.2). */
  tick(): Promise<void>;
  start(): void;
  stop(): void;
};

export type EngineOptions = {
  repository: EvaluationRepository;
  /**
   * Diffusion d'une alerte ouverte (TASKS.md 5.6).
   *
   * Injectée plutôt que le serveur Socket.IO : le moteur se teste alors sans
   * ouvrir de port, et ce qui est vérifié est bien ce qui part — l'unité visée
   * et l'alerte elle-même.
   */
  publish: (unitId: string, alert: AlertRow) => void;
  /**
   * Panne pendant un cycle. Sans ce point de sortie, une base injoignable
   * arrêterait la surveillance en silence : la console resterait vide et
   * passerait pour une situation calme.
   */
  onError?: (error: Error) => void;
  intervalMs?: number;
  now?: () => Date;
};

/**
 * Configuration retenue pour un couple véhicule × type de règle.
 *
 * `params` vaut `undefined` quand rien n'est enregistré : le registre applique
 * alors les valeurs par défaut du type.
 */
export type RuleSelection = { enabled: boolean; params: unknown };

const DEFAULT_SELECTION: RuleSelection = { enabled: true, params: undefined };

/**
 * Choisit la règle applicable, selon la précédence décrite en tête de fichier.
 *
 * Fonction pure, exportée pour être éprouvée seule : c'est elle qui décide
 * qu'une surveillance est désactivée, et une erreur ici ne se verrait sur aucun
 * test de règle — elles passeraient toutes, sans jamais être appelées.
 */
export function selectRule(
  configs: readonly RuleConfig[],
  ancestry: ReadonlyMap<string, readonly string[]>,
  vehicle: Pick<VehicleIdentity, 'vehicleId' | 'unitId'>,
  type: AlertType,
): RuleSelection {
  const candidates = configs.filter((config) => config.type === type);
  if (candidates.length === 0) return DEFAULT_SELECTION;

  const byVehicle = candidates.find((config) => config.scopeVehicleId === vehicle.vehicleId);
  if (byVehicle !== undefined) return { enabled: byVehicle.isEnabled, params: byVehicle.params };

  // La chaîne va de l'unité du véhicule vers la racine : le premier ancêtre
  // porteur d'une règle est le plus proche, et c'est lui qui l'emporte. Une
  // règle du groupement ne doit pas écraser celle qu'une compagnie s'est
  // donnée.
  for (const unitId of ancestry.get(vehicle.unitId) ?? [vehicle.unitId]) {
    const byUnit = candidates.find((config) => config.scopeUnitId === unitId);
    if (byUnit !== undefined) return { enabled: byUnit.isEnabled, params: byUnit.params };
  }

  const global = candidates.find(
    (config) => config.scopeUnitId === null && config.scopeVehicleId === null,
  );
  if (global !== undefined) return { enabled: global.isEnabled, params: global.params };

  return DEFAULT_SELECTION;
}

export function createAlertEngine(options: EngineOptions): AlertEngine {
  const intervalMs = options.intervalMs ?? ALERT_EVALUATION_INTERVAL_MS;
  const now = options.now ?? ((): Date => new Date());

  /** Véhicules ayant émis depuis le dernier cycle. Un ensemble : les doublons ne coûtent rien. */
  const pending = new Set<string>();

  let timer: NodeJS.Timeout | null = null;

  /**
   * File des cycles.
   *
   * Deux cycles concurrents évalueraient les mêmes véhicules sur le même état
   * et tenteraient d'ouvrir deux fois la même alerte. L'anti-rebond en base les
   * rattraperait, mais au prix d'une écriture inutile par cycle et d'une
   * diffusion possiblement dédoublée. La sérialisation est plus simple à tenir
   * que la course à absorber.
   */
  let queue: Promise<void> = Promise.resolve();

  const report = (error: unknown): void => {
    options.onError?.(error instanceof Error ? error : new Error(String(error)));
  };

  /**
   * Ouvre l'alerte et la diffuse — sauf si l'anti-rebond l'a écartée.
   *
   * La diffusion suit l'insertion et n'a lieu que si une ligne a réellement été
   * créée : émettre `alert:new` pour une alerte déjà ouverte ferait resonner le
   * bandeau toutes les 500 s tant que la condition dure, ce que l'anti-rebond
   * existe précisément pour éviter.
   */
  async function open(vehicle: VehicleIdentity, decision: AlertDecision): Promise<void> {
    const created = await options.repository.openAlert(vehicle.vehicleId, decision);
    if (created === null) return;

    options.publish(vehicle.unitId, created);
  }

  /**
   * Applique un jeu de règles à un sujet.
   *
   * Générique sur le sujet parce que les deux cadences ne diffèrent que par lui :
   * une trace pour les règles à la position, un état pour les règles par
   * absence. Écrire deux fois cette boucle aurait dupliqué la précédence, la
   * gestion d'erreur et l'ouverture — trois endroits où une divergence serait
   * silencieuse.
   */
  async function apply<S extends VehicleIdentity>(
    subjects: readonly S[],
    rules: readonly RegisteredRule[],
    evaluate: (rule: RegisteredRule, subject: S, params: unknown) => AlertDecision | null,
  ): Promise<void> {
    if (subjects.length === 0) return;

    const [configs, ancestry] = await Promise.all([
      options.repository.rules(),
      options.repository.unitAncestry(),
    ]);

    for (const subject of subjects) {
      for (const rule of rules) {
        const selection = selectRule(configs, ancestry, subject, rule.type);
        if (!selection.enabled) continue;

        let decision: AlertDecision | null;

        try {
          decision = evaluate(rule, subject, selection.params);
        } catch (error) {
          // Une règle qui lève ne doit pas emporter les cinq autres, ni les
          // véhicules suivants. Le défaut est signalé, la surveillance
          // continue.
          report(error);
          continue;
        }

        if (decision === null) continue;

        // Séquentiel et non `Promise.all` : deux ouvertures simultanées du même
        // type sur le même véhicule contourneraient l'anti-rebond, dont le
        // `NOT EXISTS` n'est atomique qu'à l'échelle d'une instruction.
        try {
          await open(subject, decision);
        } catch (error) {
          report(error);
        }
      }
    }
  }

  async function drain(): Promise<void> {
    if (pending.size === 0) return;

    // Vidé avant tout appel asynchrone : ce qui arrive pendant la lecture
    // appartient au cycle suivant. Sans cela, les véhicules seraient évalués
    // deux fois — sans conséquence grâce à l'anti-rebond, mais pour rien.
    const vehicleIds = [...pending];
    pending.clear();

    const ctx = { now: now() };
    const tracks = await options.repository.tracks(vehicleIds);

    await apply(
      tracks.filter((track: VehicleTrack) => track.recent.length > 0),
      POSITION_RULES,
      (rule, track, params) => rule.evaluatePosition(ctx, track, params),
    );
  }

  function flush(): Promise<void> {
    queue = queue.then(drain).catch(report);

    return queue;
  }

  function tick(): Promise<void> {
    queue = queue
      .then(async () => {
        const ctx = { now: now() };
        const states = await options.repository.states();

        await apply(states, TICK_RULES, (rule, state: VehicleState, params) =>
          rule.evaluateTick(ctx, state, params),
        );
      })
      .catch(report);

    return queue;
  }

  return {
    accept(vehicleId: string): void {
      pending.add(vehicleId);
    },

    flush,
    tick,

    start(): void {
      if (timer !== null) return;
      timer = setInterval(() => void flush(), intervalMs);
    },

    stop(): void {
      if (timer === null) return;
      clearInterval(timer);
      timer = null;
    },
  };
}
