// Messagerie tactique : `GET /messages`, `POST /messages`,
// `PATCH /messages/:id/status` (TASKS.md 3.6, PRD.md §2 F4).
//
// Trois décisions d'autorisation, distinctes et toutes nécessaires :
//
//   - **lire** demande `read message` — l'`ANALYSTE` en est exclu (PRD.md §1 :
//     « pas de messagerie ») ;
//   - **écrire à un véhicule** demande `create message`, plus la visibilité du
//     véhicule visé ;
//   - **diffuser** — à une unité ou à toute sa branche — demande `broadcast
//     message`, que seuls `ADMIN` et `COMMANDANT` possèdent. Une diffusion
//     atteint des équipages qui ne peuvent pas la refuser ; PRD.md §5 en fait
//     d'ailleurs une action à confirmation explicite côté interface.
//
// Une diffusion est journalisée (`BROADCAST_MESSAGE`, SECURITY.md §6), un
// message individuel ne l'est pas : le journal enregistre les actes dont la
// portée dépasse leur destinataire, pas chaque échange de service.

import type {
  CreateMessageInput,
  MessageStatus,
  MessageView,
  MessagesQuery,
  UpdateMessageStatusInput,
} from '@sentinel/shared';
import {
  MESSAGE_PRIORITY,
  can,
  canTransition,
  createMessageSchema,
  messagesQuerySchema,
  updateMessageStatusSchema,
} from '@sentinel/shared';
import { Router } from 'express';
import type { Request, RequestHandler } from 'express';
import { z } from 'zod';

import { jsonBody } from '../../http/body';
import { HttpError, handle, notFound } from '../../http/errors';
import { parseBody, parseParams, parseQuery } from '../../http/validate';
import { createAudited } from '../../middleware/audit';
import { sessionOf } from '../../middleware/authenticate';
import { assertUnitVisible, requirePermission } from '../../middleware/require-permission';
import type { AuditWriter } from '../audit/writer';
import { assertVehicleVisible } from '../fleet/guard';
import type { FleetRepository } from '../fleet/repository';
import { isUnitVisible } from '../scope/visible-units';
import type { MessageRow, MessagesRepository } from './repository';

const idParams = z.object({ id: z.uuid() }).strict();

function toView(row: MessageRow): MessageView {
  return {
    id: row.id,
    code: row.code,
    body: row.body,
    direction: row.direction,
    // Dérivée du code, pas stockée : c'est le tableau de PRD.md §2 F4 qui fait
    // foi, et le recopier en base le figerait au jour de l'écriture.
    priority: MESSAGE_PRIORITY[row.code],
    vehicleId: row.vehicleId,
    senderUserId: row.senderUserId,
    targetUnitId: row.targetUnitId,
    deviceTime: row.deviceTime.toISOString(),
    serverTime: row.serverTime.toISOString(),
    position: row.lat === null || row.lon === null ? null : { lat: row.lat, lon: row.lon },
    status: row.status,
    readAt: row.readAt?.toISOString() ?? null,
    handledAt: row.handledAt?.toISOString() ?? null,
  };
}

export function createMessagesRouter(deps: {
  authenticate: () => RequestHandler;
  repository: MessagesRepository;
  fleet: FleetRepository;
  audit: AuditWriter;
  now?: () => Date;
}): Router {
  const router = Router();
  const audited = createAudited(deps.audit);
  const json = jsonBody('form');
  const now = deps.now ?? ((): Date => new Date());

  /**
   * Message visible par le lecteur, ou 404.
   *
   * Même règle que la liste, appliquée à une ligne : un message de véhicule suit
   * la visibilité de son véhicule, une diffusion celle de son unité — la sienne
   * ou l'une de celles dont dépend le lecteur, puisqu'un ordre venu du dessus le
   * concerne.
   */
  async function visibleMessage(req: Request, id: string): Promise<MessageRow> {
    const session = sessionOf(req);
    const scope = await session.scope();
    const message = await deps.repository.find(id);

    if (message === null) throw notFound('ressource introuvable', `message inconnu : ${id}`);

    if (message.vehicleId !== null) {
      await assertVehicleVisible(deps.fleet, scope, message.vehicleId);
      return message;
    }

    if (message.targetUnitId !== null) {
      // La remontée vers les unités supérieures n'est pas réimplémentée ici : une
      // diffusion émise par l'unité du lecteur ou par sa propre unité de
      // rattachement le concerne, le reste suit la portée.
      if (
        isUnitVisible(scope, message.targetUnitId) ||
        message.targetUnitId === session.user.unitId
      )
        return message;

      throw notFound('ressource introuvable', `diffusion hors portée : ${id}`);
    }

    // Ni véhicule ni unité : un message sans destinataire, que rien ne produit.
    throw notFound('ressource introuvable', `message sans destinataire : ${id}`);
  }

  router.get(
    '/',
    deps.authenticate(),
    requirePermission('read', 'message'),
    handle(async (req, res) => {
      const query: MessagesQuery = parseQuery(messagesQuerySchema, req.query);
      const session = sessionOf(req);
      const scope = await session.scope();

      // Un filtre par véhicule est vérifié avant la requête : sans cela, demander
      // le fil d'un véhicule d'une autre unité rendrait une liste vide — réponse
      // correcte mais ambiguë, indiscernable d'un véhicule sans message.
      if (query.vehicleId !== undefined) {
        await assertVehicleVisible(deps.fleet, scope, query.vehicleId);
      }

      const rows = await deps.repository.list(scope, session.user.unitId, {
        ...(query.vehicleId === undefined ? {} : { vehicleId: query.vehicleId }),
        ...(query.status === undefined ? {} : { status: query.status }),
        ...(query.code === undefined ? {} : { code: query.code }),
        ...(query.from === undefined ? {} : { from: new Date(query.from) }),
        ...(query.to === undefined ? {} : { to: new Date(query.to) }),
        ...(query.before === undefined ? {} : { before: new Date(query.before) }),
        limit: query.limit,
      });

      const messages = rows.map(toView);

      res.json({
        messages,
        // Curseur : l'instant du dernier message rendu. Le fil descend dans le
        // temps, la page suivante est strictement plus ancienne.
        nextCursor: rows.length === query.limit ? (messages.at(-1)?.deviceTime ?? null) : null,
      });
    }),
  );

  router.get(
    '/:id',
    deps.authenticate(),
    requirePermission('read', 'message'),
    handle(async (req, res) => {
      const { id } = parseParams(idParams, req.params);

      res.json(toView(await visibleMessage(req, id)));
    }),
  );

  router.post(
    '/',
    deps.authenticate(),
    requirePermission('create', 'message'),
    json,
    // Rien n'est consigné pour un message individuel : le journal enregistre les
    // actes dont la portée dépasse leur destinataire, pas chaque échange de
    // service. L'extracteur rend `null` dans ce cas.
    audited('BROADCAST_MESSAGE', (req) =>
      req.broadcast === undefined
        ? null
        : {
            targetType: 'unit',
            targetId: req.broadcast.unitId,
            // Le code, pas le corps : un message libre peut contenir n'importe
            // quoi, et le journal n'a pas à en garder copie.
            metadata: { code: req.broadcast.code, scope: req.broadcast.scope },
          },
    ),
    handle(async (req, res) => {
      const body: CreateMessageInput = parseBody(createMessageSchema, req.body);
      const session = sessionOf(req);
      const scope = await session.scope();

      let vehicleId: string | null = null;
      let targetUnitId: string | null = null;

      if (body.target.kind === 'vehicle') {
        const vehicle = await assertVehicleVisible(deps.fleet, scope, body.target.vehicleId);
        vehicleId = vehicle.id;
      } else {
        // Diffusion : un droit distinct de l'envoi individuel. Le vérifier ici
        // plutôt qu'en middleware est nécessaire — le droit dépend du corps de la
        // requête, que le middleware n'a pas encore lu. La décision reste prise
        // par `can`, jamais par un test de rôle.
        if (!can(session.user, 'broadcast', 'message')) {
          throw new HttpError(403, 'FORBIDDEN', 'action non autorisée', {
            logDetail: `${session.user.username} (${session.user.role}) : diffusion de message`,
          });
        }

        // « Diffusion générale » signifie : à ma branche de l'organigramme. Le
        // destinataire est donc l'unité de l'expéditeur, et les sous-unités la
        // reçoivent par la remontée appliquée à la lecture.
        targetUnitId = body.target.kind === 'all' ? session.user.unitId : body.target.unitId;
        assertUnitVisible(scope, targetUnitId);

        req.broadcast = {
          unitId: targetUnitId,
          code: body.code,
          scope: body.target.kind === 'all' ? 'generale' : 'unite',
        };
      }

      const created = await deps.repository.create({
        code: body.code,
        body: body.body ?? null,
        senderUserId: session.user.id,
        vehicleId,
        targetUnitId,
        sentAt: now(),
      });

      res.status(201).json(toView(created));
    }),
  );

  router.patch(
    '/:id/status',
    deps.authenticate(),
    requirePermission('update', 'message'),
    json,
    handle(async (req, res) => {
      const { id } = parseParams(idParams, req.params);
      const body: UpdateMessageStatusInput = parseBody(updateMessageStatusSchema, req.body);

      const message = await visibleMessage(req, id);

      if (!canTransition(message.status, body.status)) {
        // 422 et non 409 : du point de vue de l'appelant, l'état demandé est une
        // valeur invalide pour ce message. Le message dit lequel, pour que
        // l'interface puisse se resynchroniser sans seconde requête.
        throw new HttpError(422, 'VALIDATION_FAILED', 'requête invalide', {
          details: [
            {
              path: 'status',
              message: `transition refusée : ${message.status} → ${body.status}`,
            },
          ],
          logDetail: `transition ${message.status} → ${body.status} sur ${id}`,
        });
      }

      const updated = await advance(id, message.status, body.status);

      res.json(toView(updated));
    }),
  );

  /**
   * Applique la transition, en traitant la course entre deux opérateurs.
   *
   * La garde en base (`status = from`) peut échouer alors que la lecture venait
   * de réussir : un second opérateur a acquitté le même message entre les deux.
   * Ce n'est pas une erreur — l'état visé est atteint, ou dépassé — et l'appelant
   * reçoit l'état réel plutôt qu'un conflit qu'il ne saurait pas traiter.
   */
  async function advance(id: string, from: MessageStatus, to: MessageStatus): Promise<MessageRow> {
    const updated = await deps.repository.advance(id, from, to, now());
    if (updated !== null) return updated;

    const current = await deps.repository.find(id);
    if (current === null) throw notFound('ressource introuvable', `message disparu : ${id}`);

    return current;
  }

  return router;
}
