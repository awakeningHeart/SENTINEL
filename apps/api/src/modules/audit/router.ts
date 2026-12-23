// Consultation du journal d'audit — `GET /admin/audit`.
//
// SECURITY.md §6 : « Consultable et exportable par ADMIN ». Aucune route
// d'écriture, de modification ni de suppression n'existe ici, et la base les
// refuserait de toute façon (migration `audit_log_append_only`).
//
// La consultation du journal est elle-même journalisée. Ce n'est pas de la
// symétrie gratuite : savoir qui est allé lire les traces, et lesquelles, fait
// partie de ce qu'on cherche à établir après un incident.

import { getDb } from '@sentinel/db';
import { auditQuerySchema } from '@sentinel/shared';
import type { AuditEntry, AuditQuery } from '@sentinel/shared';
import { Router } from 'express';

import { handle } from '../../http/errors';
import { parseQuery } from '../../http/validate';
import { createAudited } from '../../middleware/audit';
import { requirePermission } from '../../middleware/require-permission';
import type { AuditWriter } from './writer';

type AuditRow = {
  id: bigint;
  actorId: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  metadata: unknown;
  ip: string | null;
  createdAt: Date;
};

/**
 * `id` est un `bigint` en base : il sort en `BigInt`, que `JSON.stringify` ne
 * sait pas sérialiser — il lève. Rendu en chaîne, comme tout identifiant qui
 * dépasse la précision entière de JavaScript.
 */
function toEntry(row: AuditRow): AuditEntry {
  return {
    id: row.id.toString(),
    actorId: row.actorId,
    action: row.action,
    targetType: row.targetType,
    targetId: row.targetId,
    metadata: row.metadata ?? null,
    ip: row.ip,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Valeur d'un paramètre de requête, si c'en est bien une chaîne.
 *
 * `req.query` peut rendre un tableau ou un objet imbriqué —
 * `?action[x]=y` suffit à le provoquer. Recopier cela tel quel dans la
 * colonne `metadata` laisserait un appelant choisir la forme de nos propres
 * traces d'audit.
 */
function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

export function createAuditRouter(deps: {
  authenticate: () => import('express').RequestHandler;
  audit: AuditWriter;
}): Router {
  const router = Router();
  const audited = createAudited(deps.audit);

  router.get(
    '/audit',
    deps.authenticate(),
    requirePermission('read', 'audit'),
    audited('AUDIT_VIEW', (req) => ({
      // Les filtres employés, pas les lignes obtenues : recopier le résultat
      // d'une lecture du journal dans le journal le ferait doubler de taille à
      // chaque consultation.
      metadata: {
        actorId: asString(req.query['actorId']),
        action: asString(req.query['action']),
        from: asString(req.query['from']),
        to: asString(req.query['to']),
      },
    })),
    handle(async (req, res) => {
      const query: AuditQuery = parseQuery(auditQuerySchema, req.query);

      const rows = await getDb().auditLog.findMany({
        where: {
          ...(query.actorId === undefined ? {} : { actorId: query.actorId }),
          ...(query.action === undefined ? {} : { action: query.action }),
          ...(query.from === undefined && query.to === undefined
            ? {}
            : {
                createdAt: {
                  ...(query.from === undefined ? {} : { gte: new Date(query.from) }),
                  ...(query.to === undefined ? {} : { lte: new Date(query.to) }),
                },
              }),
          // Curseur : la page suivante est strictement plus ancienne. Un
          // `OFFSET` ferait sauter des lignes à mesure que le journal grossit
          // pendant la lecture.
          ...(query.before === undefined ? {} : { id: { lt: BigInt(query.before) } }),
        },
        orderBy: { id: 'desc' },
        take: query.limit,
      });

      const entries = rows.map(toEntry);

      res.json({
        entries,
        // Curseur à passer en `before` pour la page suivante ; nul en fin de
        // journal. Le client n'a pas à savoir comment il est fabriqué.
        nextCursor: rows.length === query.limit ? (entries.at(-1)?.id ?? null) : null,
      });
    }),
  );

  return router;
}
