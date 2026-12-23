// Annotations partagées : `GET`, `POST`, `PATCH`, `DELETE /annotations`
// (PRD.md §2 F6, TASKS.md 7.12).
//
// Le module a été écrit **avec l'écran**, en phase 7, alors que la table et les
// permissions existaient depuis la phase 1 : aucune tâche de la phase 3 ne
// demandait ces routes, et une annotation ne se partage pas sans elles. L'écart
// est consigné dans TASKS.md plutôt que masqué.
//
// Trois règles, et la troisième est la seule qui ne se déduit pas des autres :
//
//   1. **Lecture** : les annotations des unités de la portée. Il n'y a pas
//      d'annotation globale — la colonne `unit_id` est obligatoire —, ce qui
//      distingue une annotation d'une zone : l'une est la vue d'une unité sur
//      sa situation, l'autre une contrainte opposable à tous.
//   2. **Création** : dans **sa propre unité**, sans choix possible. Annoter la
//      carte d'une unité voisine reviendrait à écrire dans son image commune ;
//      le besoin, s'il existe un jour, sera une décision de conception, pas un
//      paramètre oublié dans un corps de requête.
//   3. **Modification réservée à l'auteur, suppression ouverte à la portée.**
//      On ne réécrit pas la parole d'un autre — un libellé modifié resterait
//      attribué à son auteur d'origine, ce qui est une falsification. Mais on
//      doit pouvoir **retirer** de l'image commune un trait qui n'a plus lieu
//      d'y être, y compris quand son auteur est parti : sans cela, la seule
//      voie de nettoyage serait l'expiration, qu'il faut avoir pensé à poser.

import type {
  AnnotationView,
  AnnotationsQuery,
  CreateAnnotationInput,
  UpdateAnnotationInput,
} from '@sentinel/shared';
import {
  annotationsQuerySchema,
  createAnnotationSchema,
  kindOfGeometry,
  updateAnnotationSchema,
} from '@sentinel/shared';
import { Router } from 'express';
import type { Request, RequestHandler } from 'express';
import { z } from 'zod';

import { jsonBody } from '../../http/body';
import { HttpError, handle, notFound } from '../../http/errors';
import { parseBody, parseParams, parseQuery } from '../../http/validate';
import { sessionOf } from '../../middleware/authenticate';
import { assertUnitVisible, requirePermission } from '../../middleware/require-permission';
import { parseGeometry } from './repository';
import type { AnnotationRow, AnnotationsRepository } from './repository';

const idParams = z.object({ id: z.uuid() }).strict();

function toView(row: AnnotationRow): AnnotationView {
  return {
    id: row.id,
    kind: row.kind,
    label: row.label,
    geometry: parseGeometry(row),
    unitId: row.unitId,
    authorId: row.authorId,
    authorName: row.authorName,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export function createAnnotationsRouter(deps: {
  authenticate: () => RequestHandler;
  repository: AnnotationsRepository;
}): Router {
  const router = Router();
  const json = jsonBody('geometry');

  /**
   * Annotation visible, ou 404.
   *
   * 404 et non 403 pour une annotation hors portée : « interdit » confirmerait
   * l'existence de l'identifiant essayé.
   */
  async function visibleAnnotation(req: Request, id: string): Promise<AnnotationRow> {
    const scope = await sessionOf(req).scope();
    const annotation = await deps.repository.find(id);

    if (annotation === null) throw notFound('ressource introuvable', `annotation inconnue : ${id}`);
    assertUnitVisible(scope, annotation.unitId);

    return annotation;
  }

  router.get(
    '/',
    deps.authenticate(),
    requirePermission('read', 'annotation'),
    handle(async (req, res) => {
      const query: AnnotationsQuery = parseQuery(annotationsQuerySchema, req.query);
      const scope = await sessionOf(req).scope();

      const rows = await deps.repository.list(scope, {
        ...(query.kind === undefined ? {} : { kind: query.kind }),
        includeExpired: query.includeExpired,
      });

      res.json({ annotations: rows.map(toView) });
    }),
  );

  router.get(
    '/:id',
    deps.authenticate(),
    requirePermission('read', 'annotation'),
    handle(async (req, res) => {
      const { id } = parseParams(idParams, req.params);

      res.json(toView(await visibleAnnotation(req, id)));
    }),
  );

  router.post(
    '/',
    deps.authenticate(),
    requirePermission('create', 'annotation'),
    json,
    handle(async (req, res) => {
      const body: CreateAnnotationInput = parseBody(createAnnotationSchema, req.body);
      const { user } = sessionOf(req);

      const created = await deps.repository.create({
        kind: body.kind,
        label: body.label,
        geometry: body.geometry,
        // L'unité de l'auteur, jamais celle du corps de la requête : voir la
        // règle 2 en tête de fichier.
        unitId: user.unitId,
        authorId: user.id,
        expiresAt:
          body.expiresAt === undefined || body.expiresAt === null ? null : new Date(body.expiresAt),
      });

      res.status(201).json(toView(created));
    }),
  );

  router.patch(
    '/:id',
    deps.authenticate(),
    requirePermission('update', 'annotation'),
    json,
    handle(async (req, res) => {
      const { id } = parseParams(idParams, req.params);
      const body: UpdateAnnotationInput = parseBody(updateAnnotationSchema, req.body);
      const { user } = sessionOf(req);

      const annotation = await visibleAnnotation(req, id);

      if (annotation.authorId !== user.id) {
        // Ce n'est pas une question de rôle mais d'attribution : le libellé
        // resterait signé de son auteur d'origine.
        throw new HttpError(403, 'FORBIDDEN', 'action non autorisée', {
          logDetail: `${user.username} : modification de l'annotation d'un autre auteur (${id})`,
        });
      }

      // Le genre ne change pas ; une géométrie d'une autre forme serait une
      // autre annotation. Le refus est prononcé à la frontière, avec le genre
      // attendu, pour que l'appelant sache quoi corriger.
      if (body.geometry !== undefined && kindOfGeometry(body.geometry) !== annotation.kind) {
        throw new HttpError(422, 'VALIDATION_FAILED', 'requête invalide', {
          details: [
            {
              path: 'geometry',
              message: `géométrie incompatible avec le genre ${annotation.kind}`,
            },
          ],
          logDetail: `genre ${annotation.kind} contre géométrie ${body.geometry.type}`,
        });
      }

      const updated = await deps.repository.update(id, {
        ...(body.label === undefined ? {} : { label: body.label }),
        ...(body.geometry === undefined ? {} : { geometry: body.geometry }),
        ...(body.expiresAt === undefined
          ? {}
          : { expiresAt: body.expiresAt === null ? null : new Date(body.expiresAt) }),
      });

      if (updated === null) throw notFound('ressource introuvable', `annotation disparue : ${id}`);

      res.json(toView(updated));
    }),
  );

  router.delete(
    '/:id',
    deps.authenticate(),
    requirePermission('delete', 'annotation'),
    handle(async (req, res) => {
      const { id } = parseParams(idParams, req.params);

      // La portée suffit : retirer un trait périmé de l'image commune fait
      // partie de son entretien, et l'auteur peut être absent ce jour-là.
      await visibleAnnotation(req, id);

      const removed = await deps.repository.remove(id);
      if (!removed) throw notFound('ressource introuvable', `annotation disparue : ${id}`);

      res.status(204).end();
    }),
  );

  return router;
}
