// Registre des règles (TASKS.md 5.1).
//
// Le moteur ne connaît aucune règle par son nom : il parcourt ce registre. En
// ajouter une consiste à écrire un fichier et une ligne ici — et à écrire son
// fichier de tests, qu'un test du registre lui-même rend obligatoire.
//
// ## Ce que le registre fait de plus qu'une table
//
// Il **relie chaque règle au schéma de ses paramètres**. Une règle est typée sur
// sa propre forme de paramètres (`{ minutes }`, `{ thresholdPct }`…) tandis que
// la base range le tout dans une colonne `jsonb`. Le registre est l'endroit — le
// seul — où le `jsonb` redevient une forme connue, validée par le même schéma
// que celui qui garde la frontière HTTP (`ALERT_RULE_PARAMS`). Sans lui, chaque
// règle recevrait un `unknown` et se défendrait toute seule, six fois.
//
// ## `DEVIATION_ITINERAIRE` n'a pas de règle, et c'est explicite
//
// Le type existe dans l'énumération et dans le tableau de PRD.md §2 F5, mais
// aucune tâche de la phase 5 ne le demande — et surtout, le modèle de données
// ne porte aucun itinéraire assigné : il n'y a rien à quoi mesurer un écart.
// Plutôt qu'une entrée absente d'un `Record` complet, qui se lirait comme un
// oubli, le type `RuleAlertType` l'exclut nommément. Le jour où les itinéraires
// existeront, retirer l'exclusion fera échouer la compilation du registre tant
// que la règle manquera.

import type { AlertType } from '../alerts';
import { ALERT_RULE_PARAMS } from '../alerts';
import type { Severity } from '../severity';
import { BATTERIE_FAIBLE_DEFAULTS, batterieFaibleRule } from './batterie-faible';
import { EXCES_VITESSE_DEFAULTS, excesVitesseRule } from './exces-vitesse';
import { IMMOBILISATION_DEFAULTS, immobilisationRule } from './immobilisation';
import { PERTE_COMM_DEFAULTS, perteCommRule } from './perte-comm';
import { ZONE_CROSSING_DEFAULTS, entreeZoneInterditeRule, sortieDeZoneRule } from './zone';
import type { AlertDecision, Rule, RuleContext, VehicleState, VehicleTrack } from './types';

/** Les types d'alerte que le moteur sait produire. */
export type RuleAlertType = Exclude<AlertType, 'DEVIATION_ITINERAIRE'>;

export const RULE_ALERT_TYPES = [
  'IMMOBILISATION',
  'SORTIE_DE_ZONE',
  'ENTREE_ZONE_INTERDITE',
  'PERTE_COMM',
  'BATTERIE_FAIBLE',
  'EXCES_VITESSE',
] as const satisfies readonly RuleAlertType[];

/**
 * Une règle vue par le moteur : paramètres bruts en entrée, décision en sortie.
 *
 * La différence avec `Rule<P>` tient en un mot — `unknown`. Le moteur lit des
 * paramètres dans une colonne `jsonb` ; il ne peut pas savoir quelle forme
 * attend telle règle. L'enregistrement referme cette inconnue en validant les
 * paramètres avant l'appel, de sorte que le moteur n'ait jamais à choisir.
 */
export type RegisteredRule = {
  readonly type: RuleAlertType;
  readonly severity: Severity;
  readonly trigger: 'position' | 'tick';
  /** Paramètres par défaut du type, tels que PRD.md §2 F5 les fixe. */
  readonly defaults: Readonly<Record<string, unknown>>;
  evaluatePosition(ctx: RuleContext, track: VehicleTrack, params: unknown): AlertDecision | null;
  evaluateTick(ctx: RuleContext, vehicle: VehicleState, params: unknown): AlertDecision | null;
};

/**
 * Referme une règle sur le schéma de ses paramètres.
 *
 * Le cast est le seul du moteur, et il est exact : `ALERT_RULE_PARAMS` est
 * annoté sur l'union `AlertRuleParams` pour que le routeur puisse l'indexer par
 * un type calculé, mais la valeur rangée sous `type` est bien le schéma de ce
 * type-là. Ce qu'il rend est donc la forme qu'attend la règle. Le dire par une
 * assertion vaut mieux que de la propager en `unknown` jusque dans chaque
 * fichier de règle.
 *
 * **Des paramètres illisibles ne désactivent pas la règle.** Une ligne
 * `alert_rules` corrompue — écrite avant que la validation n'existe, ou par une
 * migration maladroite — ferait taire une surveillance sans que rien ne le
 * signale. Le repli sur les valeurs par défaut garde la règle active ; c'est le
 * comportement le moins dangereux des deux.
 */
function register<P>(rule: Rule<P>, defaults: P): RegisteredRule {
  const schema = ALERT_RULE_PARAMS[rule.type];

  const resolve = (raw: unknown): P => {
    const parsed = schema.safeParse(raw ?? {});

    return parsed.success ? (parsed.data as P) : defaults;
  };

  return {
    type: rule.type as RuleAlertType,
    severity: rule.severity,
    trigger: rule.trigger,
    defaults: defaults as Readonly<Record<string, unknown>>,

    evaluatePosition: (ctx, track, params) =>
      rule.onPosition?.(ctx, track, resolve(params)) ?? null,

    evaluateTick: (ctx, vehicle, params) => rule.onTick?.(ctx, vehicle, resolve(params)) ?? null,
  };
}

/**
 * Le registre.
 *
 * `Record<RuleAlertType, …>` et non un tableau : le moteur cherche par type —
 * « quelle règle pour cette ligne d'`alert_rules` ? » — et un `Record` complet
 * fait échouer la compilation si un type déclaré reste sans règle.
 */
export const RULES: Record<RuleAlertType, RegisteredRule> = {
  PERTE_COMM: register(perteCommRule, PERTE_COMM_DEFAULTS),
  IMMOBILISATION: register(immobilisationRule, IMMOBILISATION_DEFAULTS),
  BATTERIE_FAIBLE: register(batterieFaibleRule, BATTERIE_FAIBLE_DEFAULTS),
  SORTIE_DE_ZONE: register(sortieDeZoneRule, ZONE_CROSSING_DEFAULTS),
  ENTREE_ZONE_INTERDITE: register(entreeZoneInterditeRule, ZONE_CROSSING_DEFAULTS),
  EXCES_VITESSE: register(excesVitesseRule, EXCES_VITESSE_DEFAULTS),
};

/** Règles évaluées à l'arrivée d'une trame. */
export const POSITION_RULES: readonly RegisteredRule[] = Object.values(RULES).filter(
  (rule) => rule.trigger === 'position',
);

/** Règles évaluées au balayage périodique (TASKS.md 5.2). */
export const TICK_RULES: readonly RegisteredRule[] = Object.values(RULES).filter(
  (rule) => rule.trigger === 'tick',
);

/** Vrai si le moteur sait produire ce type d'alerte. */
export function isRuleAlertType(type: AlertType): type is RuleAlertType {
  return type !== 'DEVIATION_ITINERAIRE';
}
