// Ce que le moteur de règles lit et écrit (TASKS.md 5.2 à 5.5).
//
// Les règles sont pures : elles ne savent rien de PostgreSQL. Tout ce qu'elles
// jugent est rassemblé ici, et c'est ce fichier qui porte la totalité du SQL de
// la phase 5. La frontière est celle d'ARCHITECTURE.md §5 — « aucun accès
// direct à la base dans la règle ; le contexte fournit les données ».
//
// Quatre lectures et une écriture, chacune avec sa raison d'être en SQL brut :
//
//   - `tracks` : les dernières positions de plusieurs véhicules **et** leur
//     situation vis-à-vis des zones. Une distance signée à un polygone est un
//     appel PostGIS ; le client Prisma ne sait ni lire `geom` ni l'invoquer.
//   - `states` : l'état courant de la flotte pour le balayage périodique, avec
//     deux grandeurs qui ne se lisent nulle part ailleurs — depuis quand un
//     véhicule est immobile, et depuis quand son terminal se tait.
//   - `rules` et `unitAncestry` : la configuration, en Prisma, tables minuscules.
//   - `openAlert` : l'insertion, porteuse de l'anti-rebond.
//
// ## L'anti-rebond est dans la clause `WHERE` (TASKS.md 5.5)
//
// PRD.md §2 F5 : « une alerte ne se redéclenche pas avant résolution ». Le
// contrôle n'est donc pas « existe-t-il une alerte `ACTIVE` ? » mais « existe-t-il
// une alerte non close ? » — une alerte acquittée reste ouverte, quelqu'un s'en
// occupe, et en rouvrir une seconde annulerait le travail de l'opérateur qui
// vient de la prendre en charge.
//
// Il est porté par un `INSERT ... SELECT ... WHERE NOT EXISTS`, une seule
// instruction, et non par une lecture suivie d'une écriture : entre les deux,
// un second appel pourrait s'intercaler. Une contrainte d'unicité partielle
// (`UNIQUE (vehicle_id, type) WHERE status <> 'RESOLUE'`) l'exprimerait encore
// mieux, mais Prisma ne sait pas la décrire et la migration suivante la
// supprimerait — c'est le même arbitrage que pour `DeviceAssignment`, consigné
// dans `schema.prisma`.

import { Prisma, getDb } from '@sentinel/db';
import { STOP_MAX_SPEED_KMH } from '@sentinel/shared';
import type {
  AlertDecision,
  AlertType,
  RuleAlertType,
  Severity,
  TrackPoint,
  VehicleState,
  VehicleTrack,
  ZoneReading,
} from '@sentinel/shared';

import type { AlertRow } from './repository';

/**
 * Profondeur de la fenêtre relue pour les règles à confirmation.
 *
 * Le maximum admis par `ALERT_RULE_PARAMS` pour `confirmations` est 10 ; relire
 * toujours autant permet de servir n'importe quelle configuration sans que le
 * nombre de lignes lues dépende d'un paramètre — dix positions par véhicule
 * restent une lecture indexée triviale, et une règle reconfigurée prend effet
 * sans que le moteur ait à changer sa requête.
 */
export const TRACK_WINDOW = 10;

/**
 * Fenêtre de recherche de l'immobilité.
 *
 * Sans borne, déterminer « depuis quand ce véhicule n'a pas dépassé 3 km/h »
 * remonterait toute la table pour un véhicule qui n'a jamais roulé — c'est-à-dire
 * balaierait chaque partition mensuelle depuis la mise en service. Vingt-quatre
 * heures couvrent très largement un seuil qui se compte en dizaines de minutes.
 */
export const STATIONARY_LOOKBACK_HOURS = 24;

/** Une ligne de `alert_rules`, telle que le moteur en a besoin. */
export type RuleConfig = {
  readonly type: AlertType;
  readonly scopeUnitId: string | null;
  readonly scopeVehicleId: string | null;
  readonly params: unknown;
  readonly isEnabled: boolean;
};

export type EvaluationRepository = {
  /** Trace récente et lecture des zones, pour les règles à la position. */
  tracks(vehicleIds: readonly string[]): Promise<VehicleTrack[]>;
  /** État de toute la flotte en service, pour le balayage périodique. */
  states(): Promise<VehicleState[]>;
  /** Configuration enregistrée. Table minuscule, relue à chaque cycle. */
  rules(): Promise<RuleConfig[]>;
  /** Chaîne d'unités de chaque unité, d'elle-même vers la racine. */
  unitAncestry(): Promise<Map<string, string[]>>;
  /**
   * Ouvre l'alerte, sauf s'il en existe déjà une non close du même type sur le
   * même véhicule. `null` dans ce cas : l'anti-rebond a joué.
   */
  openAlert(vehicleId: string, decision: AlertDecision): Promise<AlertRow | null>;
};

/** Ligne rendue par la requête de trace : une position × une zone, ou une position seule. */
type TrackRow = {
  vehicleId: string;
  callSign: string;
  unitId: string;
  maxSpeedKmh: number;
  isActive: boolean;
  deviceTime: Date | null;
  serverTime: Date | null;
  lat: number | null;
  lon: number | null;
  speedKmh: number | null;
  headingDeg: number | null;
  batteryPct: number | null;
  geofenceId: string | null;
  geofenceName: string | null;
  geofenceKind: ZoneReading['kind'] | null;
  signedDistanceM: number | null;
};

type StateRow = {
  vehicleId: string;
  callSign: string;
  unitId: string;
  maxSpeedKmh: number;
  isActive: boolean;
  deviceTime: Date | null;
  serverTime: Date | null;
  lat: number | null;
  lon: number | null;
  speedKmh: number | null;
  headingDeg: number | null;
  positionBatteryPct: number | null;
  lastFrameAt: Date | null;
  deviceBatteryPct: number | null;
  stationarySince: Date | null;
};

const uuidArray = (ids: readonly string[]): Prisma.Sql =>
  Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`));

/**
 * Assemble les lignes plates en traces.
 *
 * La requête rend le produit position × zone : dédoubler côté SQL par un
 * agrégat JSON aurait demandé au client de réanalyser une chaîne, et coûté à
 * PostgreSQL une sérialisation par cycle. Le regroupement se fait ici, sur des
 * lignes déjà ordonnées.
 */
function toTracks(rows: readonly TrackRow[]): VehicleTrack[] {
  const tracks = new Map<string, { track: VehicleTrack; points: Map<number, TrackPoint> }>();

  for (const row of rows) {
    let entry = tracks.get(row.vehicleId);

    if (entry === undefined) {
      entry = {
        track: {
          vehicleId: row.vehicleId,
          callSign: row.callSign,
          unitId: row.unitId,
          maxSpeedKmh: row.maxSpeedKmh,
          isActive: row.isActive,
          recent: [],
        },
        points: new Map(),
      };
      tracks.set(row.vehicleId, entry);
    }

    // Véhicule sans aucune position : la jointure latérale rend une ligne vide.
    // La trace reste vide, et les règles à la position s'abstiennent d'elles-mêmes.
    if (row.deviceTime === null || row.lat === null || row.lon === null) continue;

    const key = row.deviceTime.getTime();
    let point = entry.points.get(key);

    if (point === undefined) {
      point = {
        fix: {
          lat: row.lat,
          lon: row.lon,
          speedKmh: row.speedKmh,
          headingDeg: row.headingDeg,
          deviceTime: row.deviceTime,
          serverTime: row.serverTime ?? row.deviceTime,
          batteryPct: row.batteryPct,
        },
        zones: [],
      };
      entry.points.set(key, point);
    }

    if (row.geofenceId !== null && row.geofenceKind !== null && row.signedDistanceM !== null) {
      (point.zones as ZoneReading[]).push({
        geofenceId: row.geofenceId,
        name: row.geofenceName ?? '',
        kind: row.geofenceKind,
        signedDistanceM: row.signedDistanceM,
      });
    }
  }

  return [...tracks.values()].map(({ track, points }) => ({
    ...track,
    // La plus récente en tête : `deviceTime` décroissant, comme l'exige le
    // contrat de `VehicleTrack`. L'ordre vient déjà de la requête ; il est
    // rétabli ici parce que le regroupement par `Map` ne le garantit pas
    // formellement.
    recent: [...points.values()].sort(
      (a, b) => b.fix.deviceTime.getTime() - a.fix.deviceTime.getTime(),
    ),
  }));
}

function toState(row: StateRow): VehicleState {
  const hasFix = row.deviceTime !== null && row.lat !== null && row.lon !== null;

  return {
    vehicleId: row.vehicleId,
    callSign: row.callSign,
    unitId: row.unitId,
    maxSpeedKmh: row.maxSpeedKmh,
    isActive: row.isActive,
    lastFix: hasFix
      ? {
          // Les trois lectures sont gardées par `hasFix` ; TypeScript ne le
          // déduit pas d'un booléen intermédiaire, d'où les `??` — jamais
          // atteints.
          lat: row.lat ?? 0,
          lon: row.lon ?? 0,
          speedKmh: row.speedKmh,
          headingDeg: row.headingDeg,
          deviceTime: row.deviceTime ?? new Date(0),
          serverTime: row.serverTime ?? row.deviceTime ?? new Date(0),
          batteryPct: row.positionBatteryPct,
        }
      : null,
    lastFrameAt: row.lastFrameAt,
    stationarySince: row.stationarySince,
    // La batterie du terminal, pas celle recopiée dans la position : elle n'est
    // jamais effacée par une trame qui n'en porte pas.
    batteryPct: row.deviceBatteryPct,
  };
}

export function createEvaluationRepository(): EvaluationRepository {
  const db = getDb();

  return {
    async tracks(vehicleIds: readonly string[]): Promise<VehicleTrack[]> {
      if (vehicleIds.length === 0) return [];

      const rows = await db.$queryRaw<TrackRow[]>`
        WITH RECURSIVE targets AS (
          SELECT v.id, v.call_sign, v.unit_id, v.max_speed_kmh, v.is_active
          FROM vehicles v
          WHERE v.id IN (${uuidArray(vehicleIds)})
        ),
        -- Remontée de l'organigramme : une zone déclarée par une unité vaut
        -- pour ses sous-unités, comme la visibilité (TASKS.md 2.4). Sans cela,
        -- une zone d'opérations posée au niveau du groupement ne contraindrait
        -- aucun véhicule, puisque aucun véhicule n'appartient au groupement.
        -- UNION et non UNION ALL : la déduplication fait terminer la récursion
        -- même si l'arbre contient un cycle.
        ancestry AS (
          SELECT t.id AS vehicle_id, u.id AS unit_id, u.parent_id
          FROM targets t
          JOIN units u ON u.id = t.unit_id
          UNION
          SELECT a.vehicle_id, parent.id, parent.parent_id
          FROM ancestry a
          JOIN units parent ON parent.id = a.parent_id
        ),
        recent AS (
          SELECT t.id AS vehicle_id, p.device_time, p.server_time, p.geom,
                 p.speed_kmh, p.heading_deg, p.battery_pct
          FROM targets t
          -- Jointure latérale à gauche : un véhicule sans position doit rester
          -- dans le résultat, sans quoi l'appelant ne saurait pas le distinguer
          -- d'un identifiant inexistant.
          LEFT JOIN LATERAL (
            SELECT p.device_time, p.server_time, p.geom,
                   p.speed_kmh, p.heading_deg, p.battery_pct
            FROM positions p
            WHERE p.vehicle_id = t.id
            ORDER BY p.device_time DESC
            LIMIT ${TRACK_WINDOW}
          ) p ON TRUE
        )
        SELECT
          t.id                    AS "vehicleId",
          t.call_sign             AS "callSign",
          t.unit_id               AS "unitId",
          t.max_speed_kmh         AS "maxSpeedKmh",
          t.is_active             AS "isActive",
          r.device_time           AS "deviceTime",
          r.server_time           AS "serverTime",
          ST_Y(r.geom::geometry)  AS "lat",
          ST_X(r.geom::geometry)  AS "lon",
          r.speed_kmh             AS "speedKmh",
          r.heading_deg           AS "headingDeg",
          r.battery_pct           AS "batteryPct",
          g.id                    AS "geofenceId",
          g.name                  AS "geofenceName",
          g.kind::text            AS "geofenceKind",
          -- Distance **signée** à la frontière : positive dedans (profondeur de
          -- pénétration), négative dehors. Une seule grandeur porte l'hystérésis
          -- dans les deux sens (voir rules/zone.ts).
          CASE
            WHEN ST_Intersects(g.geom, r.geom)
              THEN  ST_Distance(ST_Boundary(g.geom::geometry)::geography, r.geom)
            ELSE   -ST_Distance(g.geom, r.geom)
          END                     AS "signedDistanceM"
        FROM targets t
        LEFT JOIN recent r ON r.vehicle_id = t.id
        -- Seuls les deux genres que les règles interrogent : calculer la
        -- distance à une zone de surveillance ou à un point de contrôle serait
        -- un appel PostGIS par position dont personne ne lirait le résultat.
        LEFT JOIN geofences g
          ON r.geom IS NOT NULL
         AND g.is_active
         AND g.kind IN ('AUTORISEE'::geofence_kind, 'INTERDITE'::geofence_kind)
         AND (
           g.unit_id IS NULL
           OR EXISTS (
             SELECT 1 FROM ancestry a
             WHERE a.vehicle_id = t.id AND a.unit_id = g.unit_id
           )
         )
        ORDER BY t.id, r.device_time DESC`;

      return toTracks(rows);
    },

    async states(): Promise<VehicleState[]> {
      const rows = await db.$queryRaw<StateRow[]>`
        SELECT
          v.id                      AS "vehicleId",
          v.call_sign               AS "callSign",
          v.unit_id                 AS "unitId",
          v.max_speed_kmh           AS "maxSpeedKmh",
          v.is_active               AS "isActive",
          lp.device_time            AS "deviceTime",
          lp.server_time            AS "serverTime",
          ST_Y(lp.geom::geometry)   AS "lat",
          ST_X(lp.geom::geometry)   AS "lon",
          lp.speed_kmh              AS "speedKmh",
          lp.heading_deg            AS "headingDeg",
          lp.battery_pct            AS "positionBatteryPct",
          d.last_seen_at            AS "lastFrameAt",
          d.battery_pct             AS "deviceBatteryPct",
          stat.stationary_since     AS "stationarySince"
        FROM vehicles v
        LEFT JOIN vehicle_last_position lp ON lp.vehicle_id = v.id
        -- Terminal actuellement affecté : l'affectation ouverte la plus
        -- récente. C'est de lui que viennent la fraîcheur de liaison et le
        -- niveau de batterie, deux grandeurs du terminal et non du véhicule.
        LEFT JOIN LATERAL (
          SELECT da.device_id
          FROM device_assignments da
          WHERE da.vehicle_id = v.id AND da.ended_at IS NULL
          ORDER BY da.started_at DESC
          LIMIT 1
        ) cur ON TRUE
        LEFT JOIN devices d ON d.id = cur.device_id AND NOT d.is_revoked
        -- Début de la série ininterrompue de positions sous le seuil d'arrêt :
        -- la plus ancienne position postérieure à la dernière position rapide.
        --
        -- Le seuil est passé en paramètre depuis STOP_MAX_SPEED_KMH, la
        -- constante des arrêts de l'historique : un 3 écrit en dur ici
        -- donnerait un véhicule « à l'arrêt » sur la fiche statistiques et « en
        -- mouvement » pour le moteur, sur les mêmes données.
        --
        -- Une vitesse absente **rompt** la série : un terminal qui ne mesure pas
        -- sa vitesse n'observe pas une immobilité, il ne dit rien. Ouvrir une
        -- alerte d'immobilisation sur une absence de mesure serait affirmer ce
        -- qu'on ignore.
        LEFT JOIN LATERAL (
          SELECT MIN(p.device_time) AS stationary_since
          FROM positions p
          WHERE p.vehicle_id = v.id
            AND p.device_time > now() - ${`${STATIONARY_LOOKBACK_HOURS} hours`}::interval
            AND p.device_time > COALESCE((
              SELECT MAX(q.device_time)
              FROM positions q
              WHERE q.vehicle_id = v.id
                AND q.device_time > now() - ${`${STATIONARY_LOOKBACK_HOURS} hours`}::interval
                AND (q.speed_kmh IS NULL OR q.speed_kmh > ${STOP_MAX_SPEED_KMH}::real)
            ), '-infinity'::timestamptz)
        ) stat ON TRUE
        -- Un véhicule retiré du parc ne produit aucune alerte : les règles le
        -- vérifient aussi, mais l'écarter ici épargne la lecture.
        WHERE v.is_active
        ORDER BY v.call_sign`;

      return rows.map(toState);
    },

    async rules(): Promise<RuleConfig[]> {
      // Relue à chaque cycle, sans cache : la table compte au plus quelques
      // dizaines de lignes, et un cache ferait attendre une minute à
      // l'administrateur qui vient de désactiver une règle pendant un incident.
      //
      // **L'ordre est imposé.** Rien n'interdit deux règles de même type et de
      // même portée — le CRUD de la tâche 3.7 ne l'empêche pas —, et sans tri
      // la précédence dépendrait de l'ordre où PostgreSQL rend les lignes,
      // c'est-à-dire de rien de stable. La plus ancienne l'emporte : une
      // configuration en place ne change pas de sens parce qu'un doublon vient
      // d'être créé à côté d'elle.
      return db.alertRule.findMany({
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          type: true,
          scopeUnitId: true,
          scopeVehicleId: true,
          params: true,
          isEnabled: true,
        },
      });
    },

    async unitAncestry(): Promise<Map<string, string[]>> {
      const units = await db.unit.findMany({ select: { id: true, parentId: true } });
      const parents = new Map(units.map((unit) => [unit.id, unit.parentId]));
      const ancestry = new Map<string, string[]>();

      for (const unit of units) {
        const chain: string[] = [];
        let current: string | null = unit.id;

        // `parents.size` borne la remontée : un `parent_id` formant un cycle —
        // que le schéma n'interdit pas — ferait boucler indéfiniment. Même
        // précaution que le `UNION` du CTE récursif.
        while (current !== null && chain.length <= parents.size) {
          chain.push(current);
          current = parents.get(current) ?? null;
        }

        ancestry.set(unit.id, chain);
      }

      return ancestry;
    },

    async openAlert(vehicleId: string, decision: AlertDecision): Promise<AlertRow | null> {
      const rows = await db.$queryRaw<
        {
          id: string;
          type: RuleAlertType;
          vehicleId: string;
          severity: Severity;
          status: 'ACTIVE';
          triggeredAt: Date;
          context: unknown;
          ackById: string | null;
          ackAt: Date | null;
          resolvedAt: Date | null;
          resolution: string | null;
        }[]
      >`
        INSERT INTO alerts (
          id, type, vehicle_id, severity, status, triggered_at, context, created_at
        )
        SELECT
          gen_random_uuid(),
          ${decision.type}::alert_type,
          ${vehicleId}::uuid,
          ${decision.severity}::severity,
          'ACTIVE'::alert_status,
          ${decision.triggeredAt},
          ${JSON.stringify(decision.evidence)}::jsonb,
          now()
        -- L'anti-rebond (TASKS.md 5.5) : une seule instruction, pas de fenêtre
        -- entre le contrôle et l'écriture. « Non close » et non « active » —
        -- une alerte acquittée est prise en charge, en rouvrir une seconde
        -- effacerait le geste de l'opérateur.
        WHERE NOT EXISTS (
          SELECT 1 FROM alerts a
          WHERE a.vehicle_id = ${vehicleId}::uuid
            AND a.type = ${decision.type}::alert_type
            AND a.status <> 'RESOLUE'::alert_status
        )
        RETURNING
          id                AS "id",
          type::text        AS "type",
          vehicle_id        AS "vehicleId",
          severity::text    AS "severity",
          status::text      AS "status",
          triggered_at      AS "triggeredAt",
          context           AS "context",
          ack_by            AS "ackById",
          ack_at            AS "ackAt",
          resolved_at       AS "resolvedAt",
          resolution        AS "resolution"`;

      return rows[0] ?? null;
    },
  };
}
