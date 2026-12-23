// `GET /fleet/snapshot` — dernière position de toute la flotte visible
// (TASKS.md 3.1, ARCHITECTURE.md §4).
//
// Aucun paramètre de requête, volontairement. C'est la vue d'ouverture de la
// console : elle rend la flotte visible en entier, et l'interface filtre
// ensuite localement sur 200 lignes (PRD.md §2 F2 — recherche, filtres par
// unité, statut, type). Des filtres serveur ajouteraient une frontière à
// valider et une combinatoire à tester pour économiser quelques kilo-octets sur
// un réseau local.
//
// Permission `read position` et non `read vehicle` : cette route rend des
// positions courantes, c'est-à-dire du temps réel. C'est ce qui la ferme à
// l'`ANALYSTE`, à qui PRD.md §1 accorde l'historique et le refuse — sans cette
// distinction, « pas de temps réel » ne serait qu'une phrase du PRD.

import type { FleetPosition, FleetSnapshot, FleetVehicle } from '@sentinel/shared';
import { vehicleStatus } from '@sentinel/shared';
import { Router } from 'express';
import type { RequestHandler } from 'express';

import { handle } from '../../http/errors';
import { sessionOf } from '../../middleware/authenticate';
import { requirePermission } from '../../middleware/require-permission';
import type { FleetRepository, FleetRow } from './repository';

/**
 * Position d'une ligne du snapshot, ou `null` si le `LEFT JOIN` n'a rien
 * rapporté.
 *
 * Les quatre colonnes sont vérifiées ensemble : elles viennent de la même ligne
 * jointe et sont donc nulles ensemble, mais le typage ne le sait pas, et un
 * `?? 0` sur une latitude manquante placerait le véhicule dans le golfe de
 * Guinée au lieu de le déclarer inconnu.
 */
function toPosition(row: FleetRow, at: Date): FleetPosition | null {
  const { deviceTime, serverTime, lat, lon } = row;
  if (deviceTime === null || serverTime === null || lat === null || lon === null) return null;

  return {
    lat,
    lon,
    deviceTime: deviceTime.toISOString(),
    serverTime: serverTime.toISOString(),
    // Un âge négatif n'a pas de sens à l'affichage : il apparaîtrait pour une
    // trame dont l'horodatage devance l'horloge du serveur, ce que l'ingestion
    // tolère à cinq minutes près (`POSITION_MAX_SKEW_MS`).
    ageMs: Math.max(0, at.getTime() - deviceTime.getTime()),
    receivedAgeMs: Math.max(0, at.getTime() - serverTime.getTime()),
    speedKmh: row.speedKmh,
    headingDeg: row.headingDeg,
    batteryPct: row.batteryPct,
    ignition: row.ignition,
  };
}

/**
 * Met une ligne en forme, âges compris.
 *
 * `at` est l'instant de référence de tout l'instantané : une horloge relue par
 * véhicule donnerait 200 âges calculés sur 200 instants différents, et deux
 * véhicules ayant émis ensemble n'auraient pas le même âge.
 */
function toVehicle(row: FleetRow, at: Date): FleetVehicle {
  const lastPosition = toPosition(row, at);

  return {
    vehicleId: row.vehicleId,
    callSign: row.callSign,
    type: row.type,
    unitId: row.unitId,
    maxSpeedKmh: row.maxSpeedKmh,
    isActive: row.isActive,
    status: vehicleStatus({
      isActive: row.isActive,
      positionAgeMs: lastPosition?.ageMs ?? null,
    }),
    lastPosition,
  };
}

export function createFleetRouter(deps: {
  authenticate: () => RequestHandler;
  repository: FleetRepository;
  now?: () => Date;
}): Router {
  const router = Router();
  const now = deps.now ?? ((): Date => new Date());

  router.get(
    '/snapshot',
    deps.authenticate(),
    requirePermission('read', 'position'),
    handle(async (req, res) => {
      const scope = await sessionOf(req).scope();
      const at = now();

      const rows = await deps.repository.snapshot(scope);

      const body: FleetSnapshot = {
        generatedAt: at.toISOString(),
        vehicles: rows.map((row) => toVehicle(row, at)),
      };

      res.json(body);
    }),
  );

  return router;
}
