import { severityRank } from '@sentinel/shared';
import type { AlertStatus, AlertType, AlertView, Severity } from '@sentinel/shared';

/**
 * Filtres de la console (TASKS.md 7.8).
 *
 * `'TOUTES'` plutôt qu'un `undefined` pour l'état : le filtre est une **valeur
 * choisie**, qui entre dans la clé de cache et se lit dans l'interface. Un
 * champ absent et un champ « tous » seraient deux façons d'écrire la même
 * chose, et deux entrées de cache pour la même liste.
 */
export type AlertFilters = {
  readonly status: AlertStatus | 'TOUTES';
  readonly severity: Severity | null;
  readonly type: AlertType | null;
};

/**
 * Filtres par défaut : ce qu'il y a à traiter.
 *
 * C'est **la même valeur** que celle dont se sert le bandeau, et c'est
 * volontaire : les deux partagent alors une entrée de cache, donc une seule
 * requête et une seule liste tenue à jour par le fil temps réel. Un bandeau
 * qui interrogerait sa propre route afficherait tôt ou tard un compte
 * différent de celui de la console ouverte à côté.
 */
export const ACTIVE_ONLY: AlertFilters = { status: 'ACTIVE', severity: null, type: null };

/** Nombre d'alertes demandées. Voir `fetchAlerts` : la console ne pagine pas. */
export const ALERTS_PAGE_SIZE = 50;

/** Paramètres de requête correspondants. Les filtres absents ne sont pas envoyés. */
export function toQuery(filters: AlertFilters): Record<string, string | number | undefined> {
  return {
    ...(filters.status === 'TOUTES' ? {} : { status: filters.status }),
    ...(filters.severity === null ? {} : { severity: filters.severity }),
    ...(filters.type === null ? {} : { type: filters.type }),
    limit: ALERTS_PAGE_SIZE,
  };
}

/** Vrai si l'opérateur a touché aux filtres : distingue « rien » de « rien qui corresponde ». */
export function isFiltered(filters: AlertFilters): boolean {
  return (
    filters.status !== ACTIVE_ONLY.status || filters.severity !== null || filters.type !== null
  );
}

/**
 * Ordre d'affichage : par urgence, puis par ancienneté du déclenchement.
 *
 * Le serveur rend les alertes par instant décroissant, ce qui est le bon ordre
 * pour une **page** mais pas pour une **console** : une entrée en zone
 * interdite arrivée il y a trois minutes doit passer devant une batterie faible
 * arrivée il y a une minute. PRD.md §2 F5 le demande en creux — « une console
 * noyée d'alertes est une console ignorée » — et `severityRank` existe
 * précisément pour que ce tri ne soit pas alphabétique.
 *
 * À sévérité égale, la **plus récente** en premier : c'est celle dont
 * l'opérateur n'a pas encore connaissance.
 */
export function sortForConsole(alerts: readonly AlertView[]): readonly AlertView[] {
  return [...alerts].sort((a, b) => {
    const bySeverity = severityRank(b.severity) - severityRank(a.severity);
    if (bySeverity !== 0) return bySeverity;

    return b.triggeredAt.localeCompare(a.triggeredAt);
  });
}

/**
 * Alerte la plus urgente d'une liste, ou `null`.
 *
 * C'est celle que le bandeau montre : un bandeau qui empilerait dix lignes
 * masquerait la carte, et le nombre suffit à dire qu'il y en a d'autres.
 */
export function mostUrgent(alerts: readonly AlertView[]): AlertView | null {
  return sortForConsole(alerts)[0] ?? null;
}
