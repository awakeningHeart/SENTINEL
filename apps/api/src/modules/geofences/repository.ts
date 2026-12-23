// Lecture et écriture des zones de géorepérage (TASKS.md 3.5).
//
// Tout passe par du SQL brut : `geom` est un `geography(Polygon, 4326)` que
// Prisma déclare `Unsupported`, donc ni lisible ni renseignable par le client
// généré. Les trois fonctions PostGIS employées portent chacune une décision :
//
//   - `ST_GeomFromGeoJSON` construit la géométrie depuis le tracé reçu, sans
//     jamais interpoler de coordonnée depuis une chaîne assemblée à la main ;
//   - `ST_IsValid` refuse un polygone qui se croise. C'est le contrôle qu'exige
//     la tâche, et il n'a pas d'équivalent côté Zod ;
//   - `ST_Buffer` convertit un cercle en polygone, une fois, à l'écriture.
//
// Le tracé reçu est passé **en paramètre**, sérialisé en JSON, jamais interpolé
// dans le texte de la requête. Un polygone de mille sommets construit par
// concaténation serait une injection SQL en attente d'un nom de zone bien choisi.

import { Prisma, getDb } from '@sentinel/db';
import type { GeofenceKind, GeofenceShape, PolygonGeometry } from '@sentinel/shared';

import { unitScopeOrGlobalSql } from '../scope/sql';
import type { UnitScope } from '../scope/visible-units';

/** Une zone telle qu'elle sort de la base, géométrie sérialisée en GeoJSON. */
export type GeofenceRow = {
  id: string;
  name: string;
  kind: GeofenceKind;
  unitId: string | null;
  isActive: boolean;
  createdById: string;
  createdAt: Date;
  /** Rendu par `ST_AsGeoJSON` : une chaîne, que l'appelant analyse. */
  shape: string;
  areaM2: number;
};

export type CreateGeofenceRecord = {
  name: string;
  kind: GeofenceKind;
  unitId: string | null;
  createdById: string;
  shape: GeofenceShape;
};

export type UpdateGeofenceRecord = {
  name?: string | undefined;
  kind?: GeofenceKind | undefined;
  isActive?: boolean | undefined;
  shape?: GeofenceShape | undefined;
};

/**
 * Refus d'un tracé par PostGIS.
 *
 * Le motif vient de `ST_IsValidReason` : « Self-intersection at or near point
 * … ». Il est transmis à l'appelant — c'est une propriété du tracé qu'il vient
 * d'envoyer, pas une information sur le système — et c'est la seule façon pour
 * lui de corriger son polygone.
 */
export class InvalidGeometry extends Error {
  constructor(readonly reason: string) {
    super(`géométrie invalide : ${reason}`);
    this.name = 'InvalidGeometry';
  }
}

export type GeofencesRepository = {
  list(
    scope: UnitScope,
    filters: { kind?: GeofenceKind | undefined; includeInactive: boolean },
  ): Promise<GeofenceRow[]>;
  /** Zone par identifiant, **sans** filtre de portée : l'appelant décide. */
  find(id: string): Promise<GeofenceRow | null>;
  create(record: CreateGeofenceRecord): Promise<GeofenceRow>;
  /** `null` si la zone a disparu entre-temps. */
  update(id: string, record: UpdateGeofenceRecord): Promise<GeofenceRow | null>;
  /** Vrai si une ligne a été supprimée. */
  remove(id: string): Promise<boolean>;
};

/**
 * Colonnes rendues, géométrie comprise.
 *
 * `ST_AsGeoJSON` avec six décimales : c'est ~11 cm au sol, très en dessous de la
 * précision d'un tracé à la souris, et cela divise par deux le poids d'un
 * polygone détaillé par rapport au rendu par défaut (quinze décimales, soit des
 * nanomètres).
 */
const GEOFENCE_COLUMNS = Prisma.sql`
  g.id                                AS "id",
  g.name                              AS "name",
  g.kind::text                        AS "kind",
  g.unit_id                           AS "unitId",
  g.is_active                         AS "isActive",
  g.created_by                        AS "createdById",
  g.created_at                        AS "createdAt",
  ST_AsGeoJSON(g.geom::geometry, 6)   AS "shape",
  ST_Area(g.geom)                     AS "areaM2"`;

/**
 * Géométrie à écrire, à partir de la forme reçue.
 *
 * Le cercle devient un polygone ici et nulle part ailleurs : `ST_Buffer` sur une
 * `geography` interprète le rayon en **mètres**, ce qui est le seul moyen d'obtenir
 * un disque correct loin de l'équateur — la même opération sur une `geometry` en
 * 4326 prendrait le rayon pour des degrés et produirait une ellipse d'autant plus
 * aplatie qu'on s'éloigne de l'équateur.
 *
 * `ST_MakeValid` n'est **pas** appliqué : réparer en silence un tracé
 * auto-intersecté rendrait une zone que l'opérateur n'a pas dessinée, et il ne
 * s'en apercevrait qu'à la première alerte manquée. Le refus est explicite.
 */
function geometrySql(shape: GeofenceShape): Prisma.Sql {
  if (shape.type === 'Circle') {
    const center = JSON.stringify({ type: 'Point', coordinates: shape.center });

    return Prisma.sql`ST_Buffer(
      ST_SetSRID(ST_GeomFromGeoJSON(${center}), 4326)::geography,
      ${shape.radiusM}
    )`;
  }

  return Prisma.sql`ST_SetSRID(ST_GeomFromGeoJSON(${JSON.stringify(shape)}), 4326)::geography`;
}

export function createGeofencesRepository(): GeofencesRepository {
  const db = getDb();

  /**
   * Vérifie le tracé avant toute écriture (`ST_IsValid`).
   *
   * En requête séparée plutôt qu'en contrainte `CHECK` : le motif du refus est
   * ainsi lisible et renvoyable à l'appelant. Une contrainte rendrait une erreur
   * de violation sans indiquer où le polygone se croise.
   */
  async function assertValid(shape: GeofenceShape): Promise<void> {
    const rows = await db.$queryRaw<{ valid: boolean; reason: string | null }[]>`
      WITH candidate AS (SELECT ${geometrySql(shape)} AS geom)
      SELECT
        ST_IsValid(candidate.geom::geometry)       AS "valid",
        ST_IsValidReason(candidate.geom::geometry) AS "reason"
      FROM candidate`;

    const row = rows[0];
    if (row === undefined) throw new InvalidGeometry('tracé illisible');
    if (!row.valid) throw new InvalidGeometry(row.reason ?? 'tracé refusé par PostGIS');
  }

  async function byId(id: string): Promise<GeofenceRow | null> {
    const rows = await db.$queryRaw<GeofenceRow[]>`
      SELECT ${GEOFENCE_COLUMNS} FROM geofences g WHERE g.id = ${id}::uuid`;

    return rows[0] ?? null;
  }

  return {
    list(scope, filters): Promise<GeofenceRow[]> {
      const kind =
        filters.kind === undefined
          ? Prisma.empty
          : Prisma.sql`AND g.kind = ${filters.kind}::geofence_kind`;

      const active = filters.includeInactive ? Prisma.empty : Prisma.sql`AND g.is_active`;

      return db.$queryRaw<GeofenceRow[]>`
        SELECT ${GEOFENCE_COLUMNS}
        FROM geofences g
        WHERE ${unitScopeOrGlobalSql(scope, Prisma.sql`g.unit_id`)}
        ${kind}
        ${active}
        ORDER BY g.name`;
    },

    find(id): Promise<GeofenceRow | null> {
      return byId(id);
    },

    async create(record): Promise<GeofenceRow> {
      await assertValid(record.shape);

      const rows = await db.$queryRaw<{ id: string }[]>`
        INSERT INTO geofences (id, name, kind, unit_id, geom, is_active, created_by, created_at)
        VALUES (
          gen_random_uuid(),
          ${record.name},
          ${record.kind}::geofence_kind,
          ${record.unitId}::uuid,
          ${geometrySql(record.shape)},
          true,
          ${record.createdById}::uuid,
          now()
        )
        RETURNING id`;

      const id = rows[0]?.id;
      if (id === undefined) throw new Error('insertion de zone sans identifiant rendu');

      // Relecture par la vue commune : la zone renvoyée après création est
      // exactement celle que rendra la liste, surface et polygone convertis
      // compris. Recomposer la réponse à partir de l'entrée renverrait le cercle
      // demandé plutôt que le polygone enregistré.
      const created = await byId(id);
      if (created === null) throw new Error('zone introuvable juste après sa création');

      return created;
    },

    async update(id, record): Promise<GeofenceRow | null> {
      if (record.shape !== undefined) await assertValid(record.shape);

      // Chaque colonne n'est touchée que si elle est présente dans la requête :
      // `COALESCE` ne conviendrait pas, il confondrait « absent » et « nul » —
      // et `is_active = false` serait ignoré.
      const assignments = [
        record.name === undefined ? null : Prisma.sql`name = ${record.name}`,
        record.kind === undefined ? null : Prisma.sql`kind = ${record.kind}::geofence_kind`,
        record.isActive === undefined ? null : Prisma.sql`is_active = ${record.isActive}`,
        record.shape === undefined ? null : Prisma.sql`geom = ${geometrySql(record.shape)}`,
      ].filter((fragment): fragment is Prisma.Sql => fragment !== null);

      if (assignments.length === 0) return byId(id);

      const updated = await db.$executeRaw`
        UPDATE geofences SET ${Prisma.join(assignments, ', ')} WHERE id = ${id}::uuid`;

      return updated === 0 ? null : byId(id);
    },

    async remove(id): Promise<boolean> {
      const deleted = await db.$executeRaw`DELETE FROM geofences WHERE id = ${id}::uuid`;

      return deleted > 0;
    },
  };
}

/**
 * Analyse la géométrie rendue par `ST_AsGeoJSON`.
 *
 * PostGIS rend une chaîne ; la renvoyer telle quelle obligerait chaque client à
 * l'analyser lui-même et laisserait passer un texte quelconque dans un champ
 * annoncé comme un objet.
 */
export function parseShape(row: GeofenceRow): PolygonGeometry {
  return JSON.parse(row.shape) as PolygonGeometry;
}
