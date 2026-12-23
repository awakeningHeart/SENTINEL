// Lecture de l'instantané de flotte (TASKS.md 3.1, cible < 200 ms sur 200
// véhicules).
//
// Une seule requête, sur `vehicle_last_position` et non sur `positions`
// (ARCHITECTURE.md §7). C'est tout l'intérêt de cette table dérivée : le
// snapshot est un balayage de 200 lignes, pas un `DISTINCT ON` sur des
// millions. Le coût est reporté sur l'écriture, où le trigger le paie une fois
// par trame.
//
// `LEFT JOIN` et non `JOIN` : un véhicule sans aucune position doit figurer
// dans la liste. L'omettre le ferait disparaître de la carte et du panneau
// flotte — un véhicule dont on n'a jamais eu de nouvelles est précisément celui
// qu'un opérateur doit voir.
//
// SQL brut parce que `geom` est une colonne PostGIS que le client Prisma ne
// sait pas lire (`Unsupported`). `ST_Y`/`ST_X` sur le cast `::geometry` sont la
// façon canonique d'en extraire latitude et longitude.

import { Prisma, getDb } from '@sentinel/db';
import type { VehicleType } from '@sentinel/shared';

import { unitScopeSql } from '../scope/sql';
import type { UnitScope } from '../scope/visible-units';

/** Une ligne du snapshot, telle qu'elle sort de la base. */
export type FleetRow = {
  vehicleId: string;
  callSign: string;
  type: VehicleType;
  unitId: string;
  maxSpeedKmh: number;
  isActive: boolean;
  /** Nuls ensemble : aucune position connue pour ce véhicule. */
  deviceTime: Date | null;
  serverTime: Date | null;
  lat: number | null;
  lon: number | null;
  speedKmh: number | null;
  headingDeg: number | null;
  batteryPct: number | null;
  ignition: boolean | null;
};

/** Ce qu'il faut savoir d'un véhicule pour décider s'il est visible et le nommer. */
export type VehicleRecord = {
  id: string;
  callSign: string;
  unitId: string;
  maxSpeedKmh: number;
  isActive: boolean;
};

export type FleetRepository = {
  /** Dernière position de toute la flotte visible, un véhicule par ligne. */
  snapshot(scope: UnitScope): Promise<FleetRow[]>;
  /**
   * Véhicule par identifiant, **sans filtre de portée**.
   *
   * La portée est appliquée par l'appelant (`assertVehicleVisible`), et c'est
   * délibéré : renvoyer `null` pour un véhicule hors portée mélangerait deux
   * situations que le journal doit distinguer — un identifiant inexistant et une
   * tentative d'accès à une autre unité. La réponse HTTP est la même (404), la
   * trace ne l'est pas.
   */
  findVehicle(vehicleId: string): Promise<VehicleRecord | null>;
};

export function createFleetRepository(): FleetRepository {
  return {
    async snapshot(scope: UnitScope): Promise<FleetRow[]> {
      // Le filtre de portée est composé dans la requête, jamais appliqué après
      // (TASKS.md 2.4) : une pagination ajoutée demain ne pourrait pas se
      // glisser entre la lecture et le filtrage.
      return getDb().$queryRaw<FleetRow[]>`
        SELECT
          v.id                       AS "vehicleId",
          v.call_sign                AS "callSign",
          v.type::text               AS "type",
          v.unit_id                  AS "unitId",
          v.max_speed_kmh            AS "maxSpeedKmh",
          v.is_active                AS "isActive",
          p.device_time              AS "deviceTime",
          p.server_time              AS "serverTime",
          ST_Y(p.geom::geometry)     AS "lat",
          ST_X(p.geom::geometry)     AS "lon",
          p.speed_kmh                AS "speedKmh",
          p.heading_deg              AS "headingDeg",
          p.battery_pct              AS "batteryPct",
          p.ignition                 AS "ignition"
        FROM vehicles v
        LEFT JOIN vehicle_last_position p ON p.vehicle_id = v.id
        WHERE ${unitScopeSql(scope, Prisma.sql`v.unit_id`)}
        ORDER BY v.call_sign`;
    },

    findVehicle(vehicleId: string): Promise<VehicleRecord | null> {
      // Lecture par clé primaire, sans géographie : le client Prisma suffit.
      return getDb().vehicle.findUnique({
        where: { id: vehicleId },
        select: { id: true, callSign: true, unitId: true, maxSpeedKmh: true, isActive: true },
      });
    },
  };
}
