// Zones de géorepérage : `GET`, `POST`, `PATCH`, `DELETE /geofences`
// (TASKS.md 3.5, PRD.md §2 F5).
//
// Trois règles de portée, qui ne se déduisent pas l'une de l'autre :
//
//   1. **Lecture** : les zones de la portée, plus les zones sans unité. Une zone
//      globale — la berge interdite du seed — s'applique à tout le monde et doit
//      donc être visible de tout le monde ; l'écarter du filtre la ferait
//      disparaître des cartes tout en continuant à déclencher des alertes.
//   2. **Écriture sur une unité** : l'unité visée doit être dans la portée
//      (`assertUnitVisible`), sinon un commandant créerait des zones chez le
//      voisin.
//   3. **Écriture d'une zone globale** (`unitId: null`) : réservée à une portée
//      totale. Une zone sans unité contraint des unités que son auteur ne voit
//      pas nécessairement ; ce n'est pas une décision d'échelon local.
//
// Les trois écritures sont journalisées (`GEOFENCE_CREATE/UPDATE/DELETE`,
// SECURITY.md §6). La suppression consigne le nom et le type de la zone
// disparue : c'est la seule trace qui restera d'elle.

import type {
  CreateGeofenceInput,
  GeofenceView,
  GeofencesQuery,
  UpdateGeofenceInput,
} from '@sentinel/shared';
import { createGeofenceSchema, geofencesQuerySchema, updateGeofenceSchema } from '@sentinel/shared';
import { Router } from 'express';
import type { Request, RequestHandler } from 'express';
import { z } from 'zod';

import { jsonBody } from '../../http/body';
import { HttpError, handle, notFound } from '../../http/errors';
import { parseBody, parseParams, parseQuery } from '../../http/validate';
import { sessionOf } from '../../middleware/authenticate';
import { createAudited } from '../../middleware/audit';
import { assertUnitVisible, requirePermission } from '../../middleware/require-permission';
import type { AuditWriter } from '../audit/writer';
import type { UnitScope } from '../scope/visible-units';
import { InvalidGeometry, parseShape } from './repository';
import type { GeofenceRow, GeofencesRepository } from './repository';

const idParams = z.object({ id: z.uuid() }).strict();

function toView(row: GeofenceRow): GeofenceView {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    unitId: row.unitId,
    isActive: row.isActive,
    createdById: row.createdById,
    createdAt: row.createdAt.toISOString(),
    shape: parseShape(row),
    areaM2: row.areaM2,
  };
}

/**
 * Traduit un refus de PostGIS en 422.
 *
 * Le motif est renvoyé : il décrit le tracé que l'appelant vient d'envoyer, et
 * sans lui, « géométrie invalide » n'aide personne à corriger un polygone de
 * cinquante sommets.
 */
function rejectInvalidGeometry(error: unknown): never {
  if (error instanceof InvalidGeometry) {
    throw new HttpError(422, 'VALIDATION_FAILED', 'requête invalide', {
      details: [{ path: 'shape', message: error.reason }],
      logDetail: `tracé refusé par PostGIS : ${error.reason}`,
    });
  }

  throw error;
}

export function createGeofencesRouter(deps: {
  authenticate: () => RequestHandler;
  repository: GeofencesRepository;
  audit: AuditWriter;
}): Router {
  const router = Router();
  const audited = createAudited(deps.audit);
  const json = jsonBody('geometry');

  /**
   * Zone visible, ou 404.
   *
   * Une zone globale est visible de tous. Pour les autres, la portée décide — et
   * la réponse est 404, pas 403 : « interdit » confirmerait l'existence de
   * l'identifiant essayé.
   */
  async function visibleGeofence(req: Request, id: string): Promise<GeofenceRow> {
    const scope = await sessionOf(req).scope();
    const geofence = await deps.repository.find(id);

    if (geofence === null) throw notFound('ressource introuvable', `zone inconnue : ${id}`);
    if (geofence.unitId !== null) assertUnitVisible(scope, geofence.unitId);

    return geofence;
  }

  /**
   * Unité à inscrire sur une zone créée ou modifiée.
   *
   * Absente, c'est l'unité de l'auteur : le cas courant, et celui qui ne demande
   * aucune décision à l'interface. Nulle, c'est une zone globale, réservée à une
   * portée totale. Nommée, elle doit être visible.
   */
  function resolveOwner(
    requested: string | null | undefined,
    actorUnitId: string,
    scope: UnitScope,
  ): string | null {
    if (requested === undefined) return actorUnitId;

    if (requested === null) {
      if (!scope.all) {
        throw new HttpError(403, 'FORBIDDEN', 'action non autorisée', {
          logDetail: 'zone sans unité demandée par un acteur de portée partielle',
        });
      }

      return null;
    }

    // Lève une 404 si l'unité n'est pas visible : on ne confirme pas qu'elle
    // existe.
    assertUnitVisible(scope, requested);

    return requested;
  }

  router.get(
    '/',
    deps.authenticate(),
    requirePermission('read', 'geofence'),
    handle(async (req, res) => {
      const query: GeofencesQuery = parseQuery(geofencesQuerySchema, req.query);
      const scope = await sessionOf(req).scope();

      const rows = await deps.repository.list(scope, {
        ...(query.kind === undefined ? {} : { kind: query.kind }),
        includeInactive: query.includeInactive,
      });

      res.json({ geofences: rows.map(toView) });
    }),
  );

  router.get(
    '/:id',
    deps.authenticate(),
    requirePermission('read', 'geofence'),
    handle(async (req, res) => {
      const { id } = parseParams(idParams, req.params);

      res.json(toView(await visibleGeofence(req, id)));
    }),
  );

  router.post(
    '/',
    deps.authenticate(),
    requirePermission('create', 'geofence'),
    json,
    audited('GEOFENCE_CREATE', (req) => ({
      targetType: 'geofence',
      targetId: req.createdGeofence?.id ?? null,
      metadata: {
        name: req.createdGeofence?.name ?? '',
        kind: req.createdGeofence?.kind ?? '',
        unitId: req.createdGeofence?.unitId ?? null,
      },
    })),
    handle(async (req, res) => {
      const body: CreateGeofenceInput = parseBody(createGeofenceSchema, req.body);
      const { user } = sessionOf(req);
      const scope = await sessionOf(req).scope();

      const unitId = resolveOwner(body.unitId, user.unitId, scope);

      const created = await deps.repository
        .create({
          name: body.name,
          kind: body.kind,
          unitId,
          createdById: user.id,
          shape: body.shape,
        })
        .catch(rejectInvalidGeometry);

      // L'extracteur d'audit tourne après la réponse, quand les variables de ce
      // contrôleur ont disparu : l'identifiant attribué lui est transmis par la
      // requête, seul objet encore vivant à ce moment-là.
      req.createdGeofence = {
        id: created.id,
        name: created.name,
        kind: created.kind,
        unitId: created.unitId,
      };

      res.status(201).json(toView(created));
    }),
  );

  router.patch(
    '/:id',
    deps.authenticate(),
    requirePermission('update', 'geofence'),
    json,
    audited('GEOFENCE_UPDATE', (req) => ({
      targetType: 'geofence',
      targetId: typeof req.params['id'] === 'string' ? req.params['id'] : null,
      // Les champs touchés, pas leurs valeurs : un tracé de mille sommets dans le
      // journal le rendrait illisible, et une zone n'est pas une donnée que
      // l'audit a vocation à recopier.
      metadata: { fields: Object.keys((req.body ?? {}) as Record<string, unknown>).sort() },
    })),
    handle(async (req, res) => {
      const { id } = parseParams(idParams, req.params);
      const body: UpdateGeofenceInput = parseBody(updateGeofenceSchema, req.body);

      // La visibilité est vérifiée avant l'écriture : sans cela, la modification
      // aurait déjà eu lieu quand on découvrirait que la zone n'était pas visible.
      await visibleGeofence(req, id);

      const updated = await deps.repository.update(id, body).catch(rejectInvalidGeometry);
      if (updated === null) throw notFound('ressource introuvable', `zone disparue : ${id}`);

      res.json(toView(updated));
    }),
  );

  router.delete(
    '/:id',
    deps.authenticate(),
    requirePermission('delete', 'geofence'),
    audited('GEOFENCE_DELETE', (req) => ({
      targetType: 'geofence',
      targetId: typeof req.params['id'] === 'string' ? req.params['id'] : null,
      // Nom et type sont consignés parce que la ligne n'existe plus : c'est tout
      // ce qui restera de la zone supprimée.
      metadata: {
        name: req.deletedGeofence?.name ?? '',
        kind: req.deletedGeofence?.kind ?? '',
      },
    })),
    handle(async (req, res) => {
      const { id } = parseParams(idParams, req.params);
      const geofence = await visibleGeofence(req, id);

      const removed = await deps.repository.remove(id);
      if (!removed) throw notFound('ressource introuvable', `zone disparue : ${id}`);

      req.deletedGeofence = { name: geofence.name, kind: geofence.kind };

      res.status(204).end();
    }),
  );

  return router;
}
