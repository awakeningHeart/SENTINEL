import { fleetSnapshotSchema } from '@sentinel/shared';
import type { FleetSnapshot } from '@sentinel/shared';

import type { ApiClient } from './client';

/** Clés du cache de requêtes. Regroupées pour que l'invalidation soit sûre. */
export const fleetKeys = {
  all: ['fleet'] as const,
  snapshot: () => [...fleetKeys.all, 'snapshot'] as const,
};

/**
 * Instantané de la flotte visible.
 *
 * Sans paramètre : la route n'en prend pas, et l'interface filtre localement
 * sur deux cents lignes (tâche 7.4). La portée par unité est appliquée côté
 * serveur, sur le jeton — le poste ne demande jamais « la flotte de l'unité
 * X », il demande la sienne.
 */
export function fetchFleetSnapshot(
  client: ApiClient,
  signal?: AbortSignal,
): Promise<FleetSnapshot> {
  return client.request('/fleet/snapshot', {
    schema: fleetSnapshotSchema,
    ...(signal ? { signal } : {}),
  });
}
