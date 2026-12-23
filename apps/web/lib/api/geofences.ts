import { geofenceViewSchema, geofencesResponseSchema } from '@sentinel/shared';
import type { CreateGeofenceInput, GeofenceView, UpdateGeofenceInput } from '@sentinel/shared';

import type { ApiClient } from './client';

/** Clés du cache de requêtes. Regroupées pour que l'invalidation soit sûre. */
export const geofenceKeys = {
  all: ['geofences'] as const,
  list: () => [...geofenceKeys.all, 'liste'] as const,
};

/**
 * Toutes les zones de la portée, **inactives comprises**.
 *
 * `includeInactive` n'est pas un confort : sans lui, désactiver une zone la
 * ferait disparaître de l'interface au moment même où on vient de le faire, et
 * plus rien ne permettrait de la réactiver. La distinction se joue à
 * l'affichage — contour pointillé, mention « inactive » — pas au chargement.
 *
 * Aucun filtre par type : quatre types et quelques dizaines de zones se
 * trient dans le navigateur, et le panneau doit de toute façon les compter
 * toutes pour dire combien il en masque.
 */
export async function fetchGeofences(
  client: ApiClient,
  signal?: AbortSignal,
): Promise<readonly GeofenceView[]> {
  const { geofences } = await client.request('/geofences', {
    schema: geofencesResponseSchema,
    query: { includeInactive: true },
    ...(signal ? { signal } : {}),
  });

  return geofences;
}

/**
 * Crée une zone.
 *
 * La réponse est la zone **telle qu'enregistrée**, polygone converti compris :
 * un cercle envoyé revient en polygone (`ST_Buffer`). C'est elle qu'on remet
 * dans le cache, jamais l'entrée envoyée — sans quoi la carte afficherait
 * l'aperçu du navigateur et non la géométrie qui décidera des alertes.
 */
export function createGeofence(
  client: ApiClient,
  input: CreateGeofenceInput,
): Promise<GeofenceView> {
  return client.request('/geofences', {
    method: 'POST',
    body: input,
    schema: geofenceViewSchema,
  });
}

/** Modifie une zone : nom, type, activation, ou tracé. */
export function updateGeofence(
  client: ApiClient,
  id: string,
  input: UpdateGeofenceInput,
): Promise<GeofenceView> {
  return client.request(`/geofences/${id}`, {
    method: 'PATCH',
    body: input,
    schema: geofenceViewSchema,
  });
}

/** Supprime une zone. Le serveur répond 204 : il n'y a rien à analyser. */
export async function deleteGeofence(client: ApiClient, id: string): Promise<void> {
  await client.request(`/geofences/${id}`, { method: 'DELETE' });
}
