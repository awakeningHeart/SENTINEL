// Messagerie : lecture du fil et écriture des messages du poste (TASKS.md 3.6).
//
// SQL brut, pour la même raison qu'ailleurs : `geom` est une colonne PostGIS que
// Prisma ne sait ni lire ni écrire. Un message porte toujours la position de son
// émetteur (PRD.md §2 F4) et cette position doit ressortir en latitude/longitude.
//
// **La règle de visibilité est la partie délicate de ce module.** Un message est
// visible si l'une des deux conditions tient :
//
//   1. il concerne un véhicule de la portée (`vehicles.unit_id`) ;
//   2. c'est une diffusion adressée à une unité de la portée **ou à l'une des
//      unités dont dépend le lecteur**.
//
// Le second membre du « ou » est indispensable et ne se déduit pas de
// `visibleUnitIds`. La portée descend l'organigramme : un opérateur de Niamey
// voit sa compagnie et ce qu'elle porte. Une diffusion générale émise par le
// groupement est adressée au groupement, c'est-à-dire **au-dessus** de lui : sans
// la remontée, l'ordre destiné à toute la flotte n'atteindrait personne, et
// l'anomalie serait invisible — chacun verrait une messagerie qui fonctionne.

import { Prisma, getDb } from '@sentinel/db';
import type { MessageCode, MessageDirection, MessageStatus } from '@sentinel/shared';

import { unitScopeSql } from '../scope/sql';
import type { UnitScope } from '../scope/visible-units';

/** Une ligne de message, colonnes déjà nommées comme la réponse. */
export type MessageRow = {
  id: string;
  code: MessageCode;
  body: string | null;
  direction: MessageDirection;
  vehicleId: string | null;
  senderUserId: string | null;
  targetUnitId: string | null;
  deviceTime: Date;
  serverTime: Date;
  lat: number | null;
  lon: number | null;
  status: MessageStatus;
  readAt: Date | null;
  handledAt: Date | null;
};

export type MessagesFilters = {
  vehicleId?: string | undefined;
  status?: MessageStatus | undefined;
  code?: MessageCode | undefined;
  from?: Date | undefined;
  to?: Date | undefined;
  before?: Date | undefined;
  limit: number;
};

export type CreateMessageRecord = {
  code: MessageCode;
  body: string | null;
  senderUserId: string;
  vehicleId: string | null;
  targetUnitId: string | null;
  sentAt: Date;
};

export type MessagesRepository = {
  /**
   * Fil visible par ce lecteur.
   *
   * `readerUnitId` accompagne la portée : c'est le point de départ de la
   * remontée vers les unités supérieures, que la portée seule ne donne pas.
   */
  list(scope: UnitScope, readerUnitId: string, filters: MessagesFilters): Promise<MessageRow[]>;
  /** Message par identifiant, **sans** filtre de visibilité : l'appelant décide. */
  find(id: string): Promise<MessageRow | null>;
  create(record: CreateMessageRecord): Promise<MessageRow>;
  /**
   * Fait avancer l'état, et lui seul.
   *
   * La transition est vérifiée par l'appelant sur l'état lu juste avant ; la
   * garde `status = ${from}` la rejoue en base, ce qui règle le cas de deux
   * opérateurs qui acquittent le même message en même temps — le second n'écrase
   * rien et reçoit `null`.
   */
  advance(id: string, from: MessageStatus, to: MessageStatus, at: Date): Promise<MessageRow | null>;
};

const MESSAGE_COLUMNS = Prisma.sql`
  m.id                     AS "id",
  m.code::text             AS "code",
  m.body                   AS "body",
  m.direction::text        AS "direction",
  m.vehicle_id             AS "vehicleId",
  m.sender_user_id         AS "senderUserId",
  m.target_unit_id         AS "targetUnitId",
  m.device_time            AS "deviceTime",
  m.server_time            AS "serverTime",
  ST_Y(m.geom::geometry)   AS "lat",
  ST_X(m.geom::geometry)   AS "lon",
  m.status::text           AS "status",
  m.read_at                AS "readAt",
  m.handled_at             AS "handledAt"`;

export function createMessagesRepository(): MessagesRepository {
  const db = getDb();

  async function byId(id: string): Promise<MessageRow | null> {
    const rows = await db.$queryRaw<MessageRow[]>`
      SELECT ${MESSAGE_COLUMNS} FROM messages m WHERE m.id = ${id}::uuid`;

    return rows[0] ?? null;
  }

  return {
    list(scope, readerUnitId, filters): Promise<MessageRow[]> {
      const scoped = unitScopeSql(scope, Prisma.sql`v.unit_id`);
      const broadcastScoped = unitScopeSql(scope, Prisma.sql`m.target_unit_id`);

      // Portée totale : la clause de visibilité disparaît. La laisser sous forme
      // de `TRUE OR ...` fonctionnerait mais ferait porter à l'administrateur le
      // coût de la récursion sur l'organigramme, à chaque page de messages.
      const visibility = scope.all
        ? Prisma.sql`TRUE`
        : Prisma.sql`(
            (m.vehicle_id IS NOT NULL AND ${scoped})
            OR (m.target_unit_id IS NOT NULL AND (
                 ${broadcastScoped}
                 OR m.target_unit_id IN (SELECT ancestor.id FROM ancestors ancestor)
               ))
          )`;

      const filterClauses = [
        filters.vehicleId === undefined
          ? null
          : Prisma.sql`m.vehicle_id = ${filters.vehicleId}::uuid`,
        filters.status === undefined
          ? null
          : Prisma.sql`m.status = ${filters.status}::message_status`,
        filters.code === undefined ? null : Prisma.sql`m.code = ${filters.code}::message_code`,
        filters.from === undefined
          ? null
          : Prisma.sql`m.device_time >= ${filters.from}::timestamptz`,
        filters.to === undefined ? null : Prisma.sql`m.device_time <= ${filters.to}::timestamptz`,
        // Curseur : la page suivante est strictement plus ancienne. Le fil se
        // lit du plus récent au plus ancien, et il grossit pendant la lecture.
        filters.before === undefined
          ? null
          : Prisma.sql`m.device_time < ${filters.before}::timestamptz`,
      ].filter((clause): clause is Prisma.Sql => clause !== null);

      const filterSql =
        filterClauses.length === 0
          ? Prisma.empty
          : Prisma.sql`AND ${Prisma.join(filterClauses, ' AND ')}`;

      return db.$queryRaw<MessageRow[]>`
        WITH RECURSIVE ancestors AS (
          SELECT id, parent_id FROM units WHERE id = ${readerUnitId}::uuid
          UNION
          SELECT parent.id, parent.parent_id
          FROM units parent
          JOIN ancestors child ON child.parent_id = parent.id
        )
        SELECT ${MESSAGE_COLUMNS}
        FROM messages m
        LEFT JOIN vehicles v ON v.id = m.vehicle_id
        WHERE ${visibility}
        ${filterSql}
        ORDER BY m.device_time DESC, m.id DESC
        LIMIT ${filters.limit}`;
    },

    find(id): Promise<MessageRow | null> {
      return byId(id);
    },

    async create(record): Promise<MessageRow> {
      // Ni `device_id` ni `geom` : un message du poste ne provient d'aucun
      // terminal et n'a pas de position d'émission. Le trigger
      // `messages_resolve_vehicle` laisse `vehicle_id` intact dans ce cas — c'est
      // l'API qui a désigné le destinataire, après en avoir vérifié la visibilité.
      const rows = await db.$queryRaw<{ id: string }[]>`
        INSERT INTO messages (
          id, code, body, direction, vehicle_id, sender_user_id, target_unit_id,
          device_time, server_time, status
        ) VALUES (
          gen_random_uuid(),
          ${record.code}::message_code,
          ${record.body},
          'PC_VERS_VEHICULE'::direction,
          ${record.vehicleId}::uuid,
          ${record.senderUserId}::uuid,
          ${record.targetUnitId}::uuid,
          ${record.sentAt}::timestamptz,
          ${record.sentAt}::timestamptz,
          'ENVOYE'::message_status
        )
        RETURNING id`;

      const id = rows[0]?.id;
      if (id === undefined) throw new Error('insertion de message sans identifiant rendu');

      const created = await byId(id);
      if (created === null) throw new Error('message introuvable juste après sa création');

      return created;
    },

    async advance(id, from, to, at): Promise<MessageRow | null> {
      // Les deux horodatages d'accusé sont posés au passage de l'état
      // correspondant, et **jamais** écrasés ensuite : `read_at` garde l'instant
      // de la première lecture, même si le message passe plus tard à `TRAITE`.
      const updated = await db.$executeRaw`
        UPDATE messages SET
          status = ${to}::message_status,
          read_at = CASE
            WHEN read_at IS NOT NULL THEN read_at
            WHEN ${to}::message_status IN ('LU', 'TRAITE') THEN ${at}::timestamptz
            ELSE read_at
          END,
          handled_at = CASE
            WHEN handled_at IS NOT NULL THEN handled_at
            WHEN ${to}::message_status = 'TRAITE' THEN ${at}::timestamptz
            ELSE handled_at
          END
        WHERE id = ${id}::uuid AND status = ${from}::message_status`;

      return updated === 0 ? null : byId(id);
    },
  };
}
