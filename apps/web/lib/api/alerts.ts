import { alertViewSchema, alertsPageSchema } from '@sentinel/shared';
import type { AlertView, AlertsPage } from '@sentinel/shared';

import type { AlertFilters } from '../alerts/filters';
import { ACTIVE_ONLY, toQuery } from '../alerts/filters';
import type { ApiClient } from './client';

/**
 * Clés du cache de requêtes.
 *
 * Les filtres **entrent dans la clé**, et c'est ce qui fait que le bandeau et
 * la console partagent une seule entrée tant que la console est sur ses filtres
 * par défaut : la même liste d'alertes à traiter, chargée une fois. Dès que
 * l'opérateur filtre, la console prend sa propre entrée et le bandeau garde la
 * sienne — qui continue d'être tenue à jour par le fil temps réel.
 */
export const alertKeys = {
  all: ['alerts'] as const,
  lists: () => [...alertKeys.all, 'liste'] as const,
  list: (filters: AlertFilters) => [...alertKeys.lists(), filters] as const,
};

/**
 * Une page d'alertes.
 *
 * Aucune pagination n'est demandée au-delà de la première page : la console
 * affiche les plus récentes et le dit quand il en reste. Une console qui se
 * fait dérouler sur des centaines de lignes n'est plus une console — « une
 * console noyée d'alertes est une console ignorée » (PRD.md §2 F5) —, et la
 * réponse au « il en manque » est un filtre, pas un défilement.
 */
export function fetchAlerts(
  client: ApiClient,
  filters: AlertFilters,
  signal?: AbortSignal,
): Promise<AlertsPage> {
  return client.request('/alerts', {
    schema: alertsPageSchema,
    query: toQuery(filters),
    ...(signal ? { signal } : {}),
  });
}

/**
 * Acquitte une alerte — « vue et prise en compte » (PRD.md §2 F5).
 *
 * Sans corps : l'auteur est le porteur du jeton, et le serveur l'inscrit
 * lui-même. Une alerte déjà acquittée rend son état actuel plutôt qu'une
 * erreur — deux opérateurs qui cliquent pendant le même incident ne doivent pas
 * voir d'échec.
 */
export function ackAlert(client: ApiClient, id: string): Promise<AlertView> {
  return client.request(`/alerts/${id}/ack`, { method: 'POST', schema: alertViewSchema });
}

/** Clôt une alerte. Le commentaire est obligatoire, côté serveur comme ici. */
export function resolveAlert(
  client: ApiClient,
  id: string,
  resolution: string,
): Promise<AlertView> {
  return client.request(`/alerts/${id}/resolve`, {
    method: 'POST',
    body: { resolution },
    schema: alertViewSchema,
  });
}

/**
 * Vrai si cette clé est celle de la liste « à traiter ».
 *
 * Le pont temps réel s'en sert pour **ne pas** invalider l'entrée qu'il vient
 * de mettre à jour trait pour trait : la recharger annulerait l'intérêt de la
 * fusion, qui est d'afficher l'alerte et de la faire sonner sans attendre un
 * aller-retour. Les autres listes, filtrées par la console, sont rechargées.
 */
export function isActiveListKey(queryKey: readonly unknown[]): boolean {
  const filters = queryKey[2];
  if (typeof filters !== 'object' || filters === null) return false;

  const { status, severity, type } = filters as Partial<AlertFilters>;

  return status === ACTIVE_ONLY.status && severity === null && type === null;
}
