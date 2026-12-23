// Rattrapage après reconnexion (TASKS.md 4.4, PRD.md §2 F2).
//
// « Reconnexion automatique avec rattrapage des événements manqués
// (`since=<timestamp>`). »
//
// Le client dit depuis quand il n'écoute plus ; le serveur répond où en sont
// les véhicules qui ont bougé depuis. Trois garde-fous, tous nécessaires :
//
//   1. **La demande est validée** comme n'importe quelle frontière. Un
//      `since` illisible ne produit pas de requête SQL.
//   2. **La fenêtre est bornée** (`SYNC_MAX_WINDOW_MS`). Sans plafond, un
//      client au `since` daté de la semaine dernière ferait relire toute la
//      flotte à chaque reconnexion — et un client fautif pourrait le demander
//      en boucle.
//   3. **La portée est celle du socket**, résolue au handshake, jamais un
//      paramètre du message. Le rattrapage est une lecture de données comme une
//      autre : il passe par `unitScopeSql`, dans la requête (TASKS.md 2.4).
//
// Un `since` postérieur à l'heure du serveur est accepté et traité comme
// « maintenant » : l'horloge d'un poste peut avancer de quelques secondes, et
// refuser la demande le laisserait sans rattrapage jusqu'à ce que quelqu'un
// règle sa pendule. La réponse est alors simplement vide.

import { SYNC_MAX_WINDOW_MS, syncRequestSchema } from '@sentinel/shared';
import type { PositionUpdate, SyncResponse } from '@sentinel/shared';

import type { UnitScope } from '../modules/scope/visible-units';
import type { RealtimeRepository, SyncRow } from './repository';

export type SyncHandler = (scope: UnitScope, payload: unknown) => Promise<SyncResponse>;

export type SyncOptions = {
  repository: RealtimeRepository;
  maxWindowMs?: number;
  now?: () => Date;
};

function toUpdate(row: SyncRow): PositionUpdate {
  return {
    vehicleId: row.vehicleId,
    lat: row.lat,
    lon: row.lon,
    speedKmh: row.speedKmh,
    headingDeg: row.headingDeg,
    deviceTime: row.deviceTime.toISOString(),
    serverTime: row.serverTime.toISOString(),
  };
}

export function createSyncHandler(options: SyncOptions): SyncHandler {
  const now = options.now ?? ((): Date => new Date());
  const maxWindowMs = options.maxWindowMs ?? SYNC_MAX_WINDOW_MS;

  return async function handleSync(scope: UnitScope, payload: unknown): Promise<SyncResponse> {
    const at = now();
    const parsed = syncRequestSchema.safeParse(payload);

    if (!parsed.success) {
      return { at: at.toISOString(), status: 'invalid', since: null, positions: [] };
    }

    const since = new Date(parsed.data.since);

    if (at.getTime() - since.getTime() > maxWindowMs) {
      // Le client recharge alors `GET /fleet/snapshot`, qui lui rend la flotte
      // entière pour le même prix qu'une poignée de véhicules.
      return { at: at.toISOString(), status: 'too-old', since: parsed.data.since, positions: [] };
    }

    const rows = await options.repository.positionsSince(scope, since);

    return {
      at: at.toISOString(),
      status: 'ok',
      since: parsed.data.since,
      positions: rows.map(toUpdate),
    };
  };
}
