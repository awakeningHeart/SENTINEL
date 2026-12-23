// Lectures de la couche temps réel (TASKS.md 4.2 à 4.4).
//
// Deux requêtes, et rien de plus : le temps réel ne lit presque pas la base —
// c'est tout l'intérêt de `pg_notify`, qui pousse la donnée au lieu qu'on aille
// la chercher.
//
//   - `unitOfVehicles` : à quelle unité appartient un véhicule. La charge
//     publiée par le trigger ne le dit pas, et elle a raison de ne pas le dire
//     — l'affectation d'un véhicule n'a pas à être recopiée dans chaque trame.
//     C'est donc ici que la donnée devient adressable, et l'annuaire
//     (`directory.ts`) évite d'en refaire la requête à chaque lot.
//   - `positionsSince` : l'état de la flotte visible ayant bougé depuis un
//     instant, pour le rattrapage.

import { Prisma, getDb } from '@sentinel/db';

import { unitScopeSql } from '../modules/scope/sql';
import type { UnitScope } from '../modules/scope/visible-units';

/** Une ligne de rattrapage, colonnes déjà nommées comme la charge émise. */
export type SyncRow = {
  vehicleId: string;
  lat: number;
  lon: number;
  speedKmh: number | null;
  headingDeg: number | null;
  deviceTime: Date;
  serverTime: Date;
};

export type RealtimeRepository = {
  /**
   * Unité de chacun de ces véhicules.
   *
   * Rend une entrée par véhicule **trouvé** : un identifiant inconnu est absent
   * de la table de résultat, jamais associé à une unité par défaut. Diffuser
   * une position dont on ne sait pas à qui elle appartient reviendrait à
   * choisir entre la perdre et l'envoyer à tout le monde ; l'appelant tranche,
   * en connaissance de cause.
   */
  unitOfVehicles(vehicleIds: readonly string[]): Promise<Map<string, string>>;
  /** Dernière position des véhicules visibles reçue après `since`. */
  positionsSince(scope: UnitScope, since: Date): Promise<SyncRow[]>;
};

export function createRealtimeRepository(): RealtimeRepository {
  return {
    async unitOfVehicles(vehicleIds: readonly string[]): Promise<Map<string, string>> {
      if (vehicleIds.length === 0) return new Map();

      // Une seule requête pour tout le lot, jamais une par véhicule : sur 200
      // véhicules qui émettent dans la même période, la seconde forme ferait
      // 200 allers-retours toutes les 500 ms.
      const rows = await getDb().vehicle.findMany({
        where: { id: { in: [...vehicleIds] } },
        select: { id: true, unitId: true },
      });

      return new Map(rows.map((row) => [row.id, row.unitId]));
    },

    /**
     * Rattrapage : où en sont les véhicules visibles qui ont bougé depuis
     * `since`.
     *
     * Lu sur `vehicle_last_position` et non sur `positions`, pour deux raisons
     * qui vont dans le même sens. D'abord la question posée : après une
     * coupure, un poste veut savoir où sont les véhicules *maintenant*, pas
     * rejouer les trames qu'il a manquées — les marqueurs sauteraient d'un
     * point à l'autre pour finir au même endroit. Ensuite le coût :
     * `positions` est partitionnée et indexée sur `device_time`, pas sur
     * `server_time` ; la même sélection y balaierait toutes les partitions de
     * la fenêtre, quand ici elle lit une ligne par véhicule.
     *
     * `server_time` et non `device_time` : le critère est « ce que le serveur a
     * appris depuis que le client n'écoute plus ». Un lot différé porte des
     * `device_time` vieux d'une demi-heure et doit malgré tout être rattrapé —
     * filtrer sur l'heure du terminal le ferait disparaître.
     */
    positionsSince(scope: UnitScope, since: Date): Promise<SyncRow[]> {
      return getDb().$queryRaw<SyncRow[]>`
        SELECT
          v.id                       AS "vehicleId",
          ST_Y(p.geom::geometry)     AS "lat",
          ST_X(p.geom::geometry)     AS "lon",
          p.speed_kmh                AS "speedKmh",
          p.heading_deg              AS "headingDeg",
          p.device_time              AS "deviceTime",
          p.server_time              AS "serverTime"
        FROM vehicle_last_position p
        JOIN vehicles v ON v.id = p.vehicle_id
        WHERE p.server_time > ${since}::timestamptz
          AND ${unitScopeSql(scope, Prisma.sql`v.unit_id`)}
        ORDER BY p.server_time ASC`;
    },
  };
}
