// Lecture et écriture des annotations partagées (TASKS.md 7.12, PRD.md §2 F6).
//
// SQL brut, pour la raison habituelle : `geom` est une colonne PostGIS que
// Prisma déclare `Unsupported`. Ici elle est `geography(Geometry, 4326)` et non
// `geography(Polygon)` comme pour les zones — un marqueur, une ligne et une
// surface partagent la même colonne, et c'est le genre (`kind`) qui dit laquelle
// des trois on lit.
//
// **Aucun contrôle `ST_IsValid` ici, contrairement aux zones.** La différence
// n'est pas un oubli : une zone décide — un polygone qui se croise rend
// `ST_Contains` imprévisible, donc une alerte de franchissement aléatoire. Une
// annotation ne décide de rien, elle se dessine. Un tracé maladroit y est un
// tracé maladroit, pas une panne silencieuse ; et l'interface refuse déjà les
// contours qui se croisent avant l'envoi.

import { Prisma, getDb } from '@sentinel/db';
import type { AnnotationGeometry, AnnotationKind } from '@sentinel/shared';

import { unitScopeSql } from '../scope/sql';
import type { UnitScope } from '../scope/visible-units';

/** Une annotation telle qu'elle sort de la base, géométrie sérialisée en GeoJSON. */
export type AnnotationRow = {
  id: string;
  kind: AnnotationKind;
  label: string;
  /** Rendu par `ST_AsGeoJSON` : une chaîne, que l'appelant analyse. */
  geometry: string;
  unitId: string;
  authorId: string;
  /** Joint à la lecture : un compte renommé se lit sous son nom actuel. */
  authorName: string;
  expiresAt: Date | null;
  createdAt: Date;
};

export type CreateAnnotationRecord = {
  kind: AnnotationKind;
  label: string;
  geometry: AnnotationGeometry;
  unitId: string;
  authorId: string;
  expiresAt: Date | null;
};

export type UpdateAnnotationRecord = {
  label?: string | undefined;
  geometry?: AnnotationGeometry | undefined;
  /** `null` efface l'échéance ; `undefined` la laisse telle quelle. */
  expiresAt?: Date | null | undefined;
};

export type AnnotationsFilters = {
  kind?: AnnotationKind | undefined;
  includeExpired: boolean;
};

export type AnnotationsRepository = {
  list(scope: UnitScope, filters: AnnotationsFilters): Promise<AnnotationRow[]>;
  /** Annotation par identifiant, **sans** filtre de portée : l'appelant décide. */
  find(id: string): Promise<AnnotationRow | null>;
  create(record: CreateAnnotationRecord): Promise<AnnotationRow>;
  /** `null` si l'annotation a disparu entre-temps. */
  update(id: string, record: UpdateAnnotationRecord): Promise<AnnotationRow | null>;
  /** Vrai si une ligne a été supprimée. */
  remove(id: string): Promise<boolean>;
};

/**
 * Colonnes rendues, géométrie et auteur compris.
 *
 * Six décimales sur `ST_AsGeoJSON`, comme pour les zones : ~11 cm au sol, très
 * en dessous de la précision d'un tracé à la souris, et deux fois plus léger que
 * le rendu par défaut.
 */
const ANNOTATION_COLUMNS = Prisma.sql`
  a.id                                AS "id",
  a.kind::text                        AS "kind",
  a.label                             AS "label",
  a.unit_id                           AS "unitId",
  a.author_id                         AS "authorId",
  u.full_name                         AS "authorName",
  a.expires_at                        AS "expiresAt",
  a.created_at                        AS "createdAt",
  ST_AsGeoJSON(a.geom::geometry, 6)   AS "geometry"`;

const FROM_ANNOTATIONS = Prisma.sql`
  FROM annotations a
  JOIN users u ON u.id = a.author_id`;

function geometrySql(geometry: AnnotationGeometry): Prisma.Sql {
  // Le tracé part **en paramètre**, jamais interpolé dans le texte de la
  // requête : une ligne de mille points assemblée par concaténation serait une
  // injection SQL en attente d'un libellé bien choisi.
  return Prisma.sql`ST_SetSRID(ST_GeomFromGeoJSON(${JSON.stringify(geometry)}), 4326)::geography`;
}

export function createAnnotationsRepository(): AnnotationsRepository {
  const db = getDb();

  async function byId(id: string): Promise<AnnotationRow | null> {
    const rows = await db.$queryRaw<AnnotationRow[]>`
      SELECT ${ANNOTATION_COLUMNS} ${FROM_ANNOTATIONS} WHERE a.id = ${id}::uuid`;

    return rows[0] ?? null;
  }

  return {
    list(scope, filters): Promise<AnnotationRow[]> {
      const kind =
        filters.kind === undefined
          ? Prisma.empty
          : Prisma.sql`AND a.kind = ${filters.kind}::annotation_kind`;

      /*
       * L'échéance est comparée à l'horloge **du serveur**.
       *
       * Une annotation expirée n'est pas supprimée : elle cesse d'être affichée.
       * La comparer à un instant fourni par le client laisserait un poste à
       * l'heure fausse voir — ou masquer — ce que ses voisins ne voient pas.
       */
      const expiry = filters.includeExpired
        ? Prisma.empty
        : Prisma.sql`AND (a.expires_at IS NULL OR a.expires_at > now())`;

      return db.$queryRaw<AnnotationRow[]>`
        SELECT ${ANNOTATION_COLUMNS}
        ${FROM_ANNOTATIONS}
        WHERE ${unitScopeSql(scope, Prisma.sql`a.unit_id`)}
        ${kind}
        ${expiry}
        ORDER BY a.created_at DESC`;
    },

    find(id): Promise<AnnotationRow | null> {
      return byId(id);
    },

    async create(record): Promise<AnnotationRow> {
      const rows = await db.$queryRaw<{ id: string }[]>`
        INSERT INTO annotations (id, kind, label, geom, unit_id, author_id, expires_at, created_at)
        VALUES (
          gen_random_uuid(),
          ${record.kind}::annotation_kind,
          ${record.label},
          ${geometrySql(record.geometry)},
          ${record.unitId}::uuid,
          ${record.authorId}::uuid,
          ${record.expiresAt},
          now()
        )
        RETURNING id`;

      const id = rows[0]?.id;
      if (id === undefined) throw new Error('insertion d’annotation sans identifiant rendu');

      // Relue par la même vue que la liste : l'annotation rendue après création
      // est exactement celle que la carte affichera, nom d'auteur compris.
      const created = await byId(id);
      if (created === null) throw new Error('annotation introuvable juste après sa création');

      return created;
    },

    async update(id, record): Promise<AnnotationRow | null> {
      // Chaque colonne n'est touchée que si la requête la porte : `COALESCE`
      // confondrait « absent » et « nul », et effacer une échéance
      // (`expiresAt: null`) deviendrait impossible.
      const assignments = [
        record.label === undefined ? null : Prisma.sql`label = ${record.label}`,
        record.geometry === undefined ? null : Prisma.sql`geom = ${geometrySql(record.geometry)}`,
        record.expiresAt === undefined ? null : Prisma.sql`expires_at = ${record.expiresAt}`,
      ].filter((fragment): fragment is Prisma.Sql => fragment !== null);

      if (assignments.length === 0) return byId(id);

      const updated = await db.$executeRaw`
        UPDATE annotations SET ${Prisma.join(assignments, ', ')} WHERE id = ${id}::uuid`;

      return updated === 0 ? null : byId(id);
    },

    async remove(id): Promise<boolean> {
      const deleted = await db.$executeRaw`DELETE FROM annotations WHERE id = ${id}::uuid`;

      return deleted > 0;
    },
  };
}

/** Analyse la géométrie rendue par `ST_AsGeoJSON`. */
export function parseGeometry(row: AnnotationRow): AnnotationGeometry {
  return JSON.parse(row.geometry) as AnnotationGeometry;
}
