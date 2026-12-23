// Façade du moteur de règles (ARCHITECTURE.md §5).
//
// Réexporté depuis `@sentinel/shared` : l'API évalue les règles, et `apps/web`
// en lira les valeurs par défaut pour afficher un formulaire de configuration
// pré-rempli (TASKS.md 7.13). Rien ici ne dépend de Node.

export type {
  AlertDecision,
  AlertEvidence,
  Rule,
  RuleContext,
  TrackPoint,
  VehicleFix,
  VehicleIdentity,
  VehicleState,
  VehicleTrack,
  ZoneReading,
} from './types';

export { POSITION_RULES, RULES, RULE_ALERT_TYPES, TICK_RULES, isRuleAlertType } from './registry';
export type { RegisteredRule, RuleAlertType } from './registry';

export { PERTE_COMM_DEFAULTS, perteCommRule } from './perte-comm';
export type { PerteCommParams } from './perte-comm';

export { IMMOBILISATION_DEFAULTS, immobilisationRule } from './immobilisation';
export type { ImmobilisationParams } from './immobilisation';

export {
  BATTERY_CRITICAL_PCT,
  BATTERIE_FAIBLE_DEFAULTS,
  batterieFaibleRule,
} from './batterie-faible';
export type { BatterieFaibleParams } from './batterie-faible';

export { ZONE_CROSSING_DEFAULTS, entreeZoneInterditeRule, sortieDeZoneRule } from './zone';
export type { ZoneCrossingParams } from './zone';

export {
  EXCES_VITESSE_DEFAULTS,
  SPEEDING_SEVERE_MARGIN_KMH,
  excesVitesseRule,
} from './exces-vitesse';
export type { ExcesVitesseParams } from './exces-vitesse';
