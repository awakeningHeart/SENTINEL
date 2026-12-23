import { POSITIONS_PAGE_MAX, positionsPageSchema, positionsStatsSchema } from '@sentinel/shared';
import type { ExportFormat, PositionsPage, PositionsStats } from '@sentinel/shared';

import type { Window } from '../history/window';
import type { ApiClient } from './client';

/**
 * Clés du cache de requêtes.
 *
 * La fenêtre entre dans la clé : deux fenêtres sont deux traces, et la seconde
 * n'a pas à écraser la première. C'est aussi ce qui rend le retour en arrière
 * gratuit — revenir sur une fenêtre déjà consultée ne coûte ni requête, ni
 * ligne de journal d'audit.
 */
export const historyKeys = {
  all: ['history'] as const,
  track: (vehicleId: string, window: Window) =>
    [...historyKeys.all, 'trace', vehicleId, window.from, window.to] as const,
  stats: (vehicleId: string, window: Window) =>
    [...historyKeys.all, 'statistiques', vehicleId, window.from, window.to] as const,
};

/**
 * La trace d'un véhicule sur une fenêtre, **en une seule requête**.
 *
 * `simplify=true` avec la limite maximale, et c'est ce couple qui garantit une
 * réponse complète :
 *
 *   - au-delà de 5 000 points, le serveur rend la fenêtre entière réduite par
 *     Douglas-Peucker, sans curseur — la simplification porte sur la
 *     trajectoire entière et n'aurait aucun sens page par page ;
 *   - en deçà, il rend les points exacts, et la limite maximale coïncide avec
 *     le seuil : la page contient donc tout ce que la fenêtre porte.
 *
 * Dans les deux cas `nextCursor` est nul et le rejeu dispose de la trace
 * entière. La réponse dit lequel des deux cas s'est produit (`simplified`), et
 * l'interface le répète : c'est la différence entre « le véhicule a suivi cette
 * route » et « à peu près cette route ».
 *
 * **Chaque appel laisse une ligne d'audit** (`VIEW_HISTORY`, SECURITY.md §6).
 * C'est la raison pour laquelle la consultation part d'un bouton et non d'une
 * frappe au clavier : personne n'a à justifier plus tard vingt consultations
 * produites par une saisie de date.
 */
export function fetchTrack(
  client: ApiClient,
  vehicleId: string,
  window: Window,
  signal?: AbortSignal,
): Promise<PositionsPage> {
  return client.request('/positions', {
    schema: positionsPageSchema,
    query: {
      vehicleId,
      from: window.from,
      to: window.to,
      simplify: true,
      limit: POSITIONS_PAGE_MAX,
    },
    ...(signal ? { signal } : {}),
  });
}

/**
 * Statistiques d'une fenêtre (TASKS.md 7.11, PRD.md §2 F3).
 *
 * Une requête distincte de celle de la trace, et non un champ de plus dans sa
 * réponse : les deux n'ont ni le même coût ni la même durée de vie. La trace se
 * charge pour être dessinée et rejouée ; les statistiques agrègent et détectent
 * les arrêts, ce qui est un balayage complet de la fenêtre. Les fondre ferait
 * payer le second à qui ne veut que la première.
 *
 * Elle est journalisée comme la trace (`VIEW_HISTORY`, mode « statistiques »).
 */
export function fetchStats(
  client: ApiClient,
  vehicleId: string,
  window: Window,
  signal?: AbortSignal,
): Promise<PositionsStats> {
  return client.request('/positions/stats', {
    schema: positionsStatsSchema,
    query: { vehicleId, from: window.from, to: window.to },
    ...(signal ? { signal } : {}),
  });
}

/**
 * Export d'une fenêtre : GeoJSON, CSV ou KML (PRD.md §2 F3).
 *
 * Rend le fichier et le nom que le serveur lui donne. **L'extraction est
 * journalisée nominativement** (SECURITY.md §5 : « un export est une extraction
 * de données sensibles, il doit laisser une trace ») — l'interface le dit à
 * l'opérateur avant qu'il ne clique, plutôt que de le lui apprendre après coup.
 *
 * Pas de cache de requêtes ici : un export n'est pas une donnée qu'on relit,
 * c'est un fichier qu'on produit. Le mémoriser servirait deux fois le même
 * contenu tout en écrivant deux lignes d'audit — le pire des deux mondes.
 */
export function exportTrack(
  client: ApiClient,
  vehicleId: string,
  window: Window,
  format: ExportFormat,
): Promise<{ readonly blob: Blob; readonly filename: string | null }> {
  return client.download('/positions/export', {
    query: { vehicleId, from: window.from, to: window.to, format },
  });
}
