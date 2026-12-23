// Conversion d'une ligne `alerts` vers la forme rendue par l'API.
//
// Extraite du routeur parce que le moteur en a besoin aussi : `alert:new` porte
// « l'alerte complète » (ARCHITECTURE.md §4), c'est-à-dire exactement ce que
// rend `GET /alerts`. Deux conversions parallèles auraient divergé au premier
// champ ajouté, et la console aurait affiché une alerte reçue par le socket
// différemment de la même alerte rechargée par l'API.

import type { AlertView } from '@sentinel/shared';

import type { AlertRow } from './repository';

export function toAlertView(row: AlertRow): AlertView {
  return {
    id: row.id,
    type: row.type,
    vehicleId: row.vehicleId,
    severity: row.severity,
    status: row.status,
    triggeredAt: row.triggeredAt.toISOString(),
    context: row.context,
    ackById: row.ackById,
    ackAt: row.ackAt?.toISOString() ?? null,
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    resolution: row.resolution,
  };
}
