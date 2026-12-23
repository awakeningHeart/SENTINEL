// Alertes et règles : `GET /alerts`, `POST /alerts/:id/ack`,
// `POST /alerts/:id/resolve`, CRUD `/alert-rules` (TASKS.md 3.7, PRD.md §2 F5).
//
// Rien ici ne **déclenche** d'alerte : le moteur est la phase 5. Ce module
// expose ce qui se consulte et ce qui se paramètre, et la séparation est
// délibérée — une règle qui s'évaluerait dans un contrôleur HTTP ne
// s'évaluerait que pour les véhicules dont quelqu'un regarde la fiche.
//
// Trois droits distincts sur le cycle de vie, tels que les fixe PRD.md §1 :
// l'`OPERATEUR` **acquitte** (« vue et prise en compte »), le `COMMANDANT`
// **clôt** (« clôture d'alertes »), et seul l'`ADMIN` **configure** les règles —
// modifier un seuil change le comportement de tout le système, pas la conduite
// d'une opération.

import type {
  AlertRuleView,
  AlertView,
  AlertsQuery,
  CreateAlertRuleInput,
  ResolveAlertInput,
  UpdateAlertRuleInput,
} from '@sentinel/shared';
import {
  ALERT_RULE_PARAMS,
  ALERT_TYPES,
  alertsQuerySchema,
  createAlertRuleSchema,
  resolveAlertSchema,
  updateAlertRuleSchema,
} from '@sentinel/shared';
import { Router } from 'express';
import type { Request, RequestHandler } from 'express';
import { z } from 'zod';

import { jsonBody } from '../../http/body';
import { handle, notFound } from '../../http/errors';
import { parseBody, parseParams, parseQuery } from '../../http/validate';
import { createAudited } from '../../middleware/audit';
import { sessionOf } from '../../middleware/authenticate';
import { assertUnitVisible, requirePermission } from '../../middleware/require-permission';
import type { AlertPublisher } from '../../realtime/alert-publisher';
import type { AuditWriter } from '../audit/writer';
import { assertVehicleVisible } from '../fleet/guard';
import type { FleetRepository } from '../fleet/repository';
import type { UnitScope } from '../scope/visible-units';
import type { AlertRow, AlertRuleRow, AlertsRepository } from './repository';
import { toAlertView } from './view';

const idParams = z.object({ id: z.uuid() }).strict();

const rulesQuerySchema = z.object({ type: z.enum(ALERT_TYPES).optional() }).strict();

const toAlert = (row: AlertRow): AlertView => toAlertView(row);

/** Une alerte visible et l'unité dont elle relève, pour la diffusion. */
type VisibleAlert = { alert: AlertRow; unitId: string };

function toRule(row: AlertRuleRow): AlertRuleView {
  return {
    id: row.id,
    type: row.type,
    scopeUnitId: row.scopeUnitId,
    scopeVehicleId: row.scopeVehicleId,
    params: row.params,
    isEnabled: row.isEnabled,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function createAlertsRouter(deps: {
  authenticate: () => RequestHandler;
  repository: AlertsRepository;
  fleet: FleetRepository;
  audit: AuditWriter;
  /**
   * Diffusion des changements d'état (TASKS.md 5.6).
   *
   * Facultative : les tests de routes montent l'API sans couche temps réel, et
   * l'exiger les obligerait à fabriquer un serveur Socket.IO pour vérifier une
   * réponse HTTP. Absente, l'alerte est enregistrée sans être diffusée — les
   * consoles la verront à leur prochaine lecture.
   */
  alerts?: AlertPublisher;
  now?: () => Date;
}): Router {
  const router = Router();
  const audited = createAudited(deps.audit);
  const json = jsonBody('form');
  const now = deps.now ?? ((): Date => new Date());

  /**
   * Alerte visible, ou 404.
   *
   * Une alerte porte toujours un véhicule : sa visibilité est donc exactement
   * celle de ce véhicule, et `assertVehicleVisible` la tranche — même 404 pour
   * une alerte inexistante et pour celle d'une autre unité.
   */
  async function visibleAlert(req: Request, id: string): Promise<VisibleAlert> {
    const scope = await sessionOf(req).scope();
    const alert = await deps.repository.find(id);

    if (alert === null) throw notFound('ressource introuvable', `alerte inconnue : ${id}`);

    // Le véhicule est conservé : son unité désigne les rooms de diffusion. Le
    // relire après coup serait une seconde requête sur la ligne qu'on vient de
    // lire pour trancher la visibilité.
    const vehicle = await assertVehicleVisible(deps.fleet, scope, alert.vehicleId);

    return { alert, unitId: vehicle.unitId };
  }

  /** Vérifie la portée demandée pour une règle : unité visible, véhicule visible, ou globale. */
  async function assertRuleScope(
    scope: UnitScope,
    scopeUnitId: string | null | undefined,
    scopeVehicleId: string | null | undefined,
  ): Promise<void> {
    if (scopeUnitId !== null && scopeUnitId !== undefined) assertUnitVisible(scope, scopeUnitId);
    if (scopeVehicleId !== null && scopeVehicleId !== undefined) {
      await assertVehicleVisible(deps.fleet, scope, scopeVehicleId);
    }
  }

  router.get(
    '/alerts',
    deps.authenticate(),
    requirePermission('read', 'alert'),
    handle(async (req, res) => {
      const query: AlertsQuery = parseQuery(alertsQuerySchema, req.query);
      const scope = await sessionOf(req).scope();

      // Le filtre par véhicule est vérifié avant la requête : une liste vide
      // serait une réponse correcte mais ambiguë, indiscernable d'un véhicule
      // sans alerte.
      if (query.vehicleId !== undefined) {
        await assertVehicleVisible(deps.fleet, scope, query.vehicleId);
      }

      const rows = await deps.repository.list(scope, {
        ...(query.status === undefined ? {} : { status: query.status }),
        ...(query.severity === undefined ? {} : { severity: query.severity }),
        ...(query.type === undefined ? {} : { type: query.type }),
        ...(query.vehicleId === undefined ? {} : { vehicleId: query.vehicleId }),
        ...(query.from === undefined ? {} : { from: new Date(query.from) }),
        ...(query.to === undefined ? {} : { to: new Date(query.to) }),
        ...(query.before === undefined ? {} : { before: new Date(query.before) }),
        limit: query.limit,
      });

      const alerts = rows.map(toAlert);

      res.json({
        alerts,
        nextCursor: rows.length === query.limit ? (alerts.at(-1)?.triggeredAt ?? null) : null,
      });
    }),
  );

  router.get(
    '/alerts/:id',
    deps.authenticate(),
    requirePermission('read', 'alert'),
    handle(async (req, res) => {
      const { id } = parseParams(idParams, req.params);

      res.json(toAlert((await visibleAlert(req, id)).alert));
    }),
  );

  /**
   * `POST /alerts/:id/ack` — « vue et prise en compte ».
   *
   * Idempotent du point de vue de l'appelant : une alerte déjà acquittée rend
   * son état actuel plutôt qu'une erreur. Deux opérateurs qui cliquent en même
   * temps pendant un incident ne doivent pas voir de message d'échec — mais
   * l'acquittement reste attribué à celui qui est passé le premier, et c'est ce
   * que la garde en base garantit.
   */
  router.post(
    '/alerts/:id/ack',
    deps.authenticate(),
    requirePermission('ack', 'alert'),
    handle(async (req, res) => {
      const { id } = parseParams(idParams, req.params);
      const { user } = sessionOf(req);

      const { unitId } = await visibleAlert(req, id);

      const acknowledged = await deps.repository.acknowledge(id, user.id, now());

      // Diffusé seulement si l'acquittement a bien eu lieu : une alerte déjà
      // acquittée par un collègue rend son état actuel sans faire clignoter une
      // seconde fois la console de tout le monde.
      if (acknowledged !== null) deps.alerts?.changed(unitId, acknowledged);

      res.json(toAlert(acknowledged ?? (await visibleAlert(req, id)).alert));
    }),
  );

  /** `POST /alerts/:id/resolve` — clôture, commentaire obligatoire (PRD.md §2 F5). */
  router.post(
    '/alerts/:id/resolve',
    deps.authenticate(),
    requirePermission('resolve', 'alert'),
    json,
    handle(async (req, res) => {
      const { id } = parseParams(idParams, req.params);
      const body: ResolveAlertInput = parseBody(resolveAlertSchema, req.body);

      const { unitId } = await visibleAlert(req, id);

      const resolved = await deps.repository.resolve(id, body.resolution, now());

      // La clôture rouvre la porte à un nouveau déclenchement : l'anti-rebond
      // ne retient que les alertes non closes. La diffusion importe donc
      // doublement — c'est aussi ce qui dit aux consoles que la surveillance
      // reprend sur ce couple véhicule × type.
      if (resolved !== null) deps.alerts?.changed(unitId, resolved);

      // Déjà résolue : l'état actuel est rendu tel quel, commentaire d'origine
      // compris. Écraser une résolution effacerait ce que le premier opérateur a
      // constaté.
      res.json(toAlert(resolved ?? (await visibleAlert(req, id)).alert));
    }),
  );

  router.get(
    '/alert-rules',
    deps.authenticate(),
    requirePermission('read', 'alertRule'),
    handle(async (req, res) => {
      const query = parseQuery(rulesQuerySchema, req.query);
      const scope = await sessionOf(req).scope();

      const rows = await deps.repository.listRules(scope, query.type);

      res.json({ rules: rows.map(toRule) });
    }),
  );

  router.post(
    '/alert-rules',
    deps.authenticate(),
    requirePermission('create', 'alertRule'),
    json,
    audited('RULE_UPDATE', (req) => ({
      targetType: 'alertRule',
      targetId: req.ruleChange?.id ?? null,
      metadata: { operation: 'creation', type: req.ruleChange?.type ?? '' },
    })),
    handle(async (req, res) => {
      const body: CreateAlertRuleInput = parseBody(createAlertRuleSchema, req.body);
      const scope = await sessionOf(req).scope();

      await assertRuleScope(scope, body.scopeUnitId, body.scopeVehicleId);

      const created = await deps.repository.createRule({
        type: body.type,
        scopeUnitId: body.scopeUnitId ?? null,
        scopeVehicleId: body.scopeVehicleId ?? null,
        params: body.params,
        isEnabled: body.isEnabled ?? true,
      });

      req.ruleChange = { id: created.id, type: created.type };

      res.status(201).json(toRule(created));
    }),
  );

  router.patch(
    '/alert-rules/:id',
    deps.authenticate(),
    requirePermission('update', 'alertRule'),
    json,
    audited('RULE_UPDATE', (req) => ({
      targetType: 'alertRule',
      targetId: typeof req.params['id'] === 'string' ? req.params['id'] : null,
      metadata: {
        operation: 'modification',
        type: req.ruleChange?.type ?? '',
        fields: Object.keys((req.body ?? {}) as Record<string, unknown>).sort(),
      },
    })),
    handle(async (req, res) => {
      const { id } = parseParams(idParams, req.params);
      const body: UpdateAlertRuleInput = parseBody(updateAlertRuleSchema, req.body);

      const existing = await visibleRule(req, id);

      // Les paramètres sont validés contre le type **de la règle enregistrée** :
      // il ne vient pas du corps de la requête, précisément pour qu'on ne puisse
      // pas le changer en passant.
      const params =
        body.params === undefined
          ? undefined
          : parseBody(ALERT_RULE_PARAMS[existing.type], body.params);

      const updated = await deps.repository.updateRule(id, {
        ...(params === undefined ? {} : { params }),
        ...(body.isEnabled === undefined ? {} : { isEnabled: body.isEnabled }),
      });

      if (updated === null) throw notFound('ressource introuvable', `règle disparue : ${id}`);

      req.ruleChange = { id: updated.id, type: updated.type };

      res.json(toRule(updated));
    }),
  );

  router.delete(
    '/alert-rules/:id',
    deps.authenticate(),
    requirePermission('delete', 'alertRule'),
    audited('RULE_UPDATE', (req) => ({
      targetType: 'alertRule',
      targetId: typeof req.params['id'] === 'string' ? req.params['id'] : null,
      metadata: { operation: 'suppression', type: req.ruleChange?.type ?? '' },
    })),
    handle(async (req, res) => {
      const { id } = parseParams(idParams, req.params);
      const existing = await visibleRule(req, id);

      const removed = await deps.repository.removeRule(id);
      if (!removed) throw notFound('ressource introuvable', `règle disparue : ${id}`);

      req.ruleChange = { id, type: existing.type };

      res.status(204).end();
    }),
  );

  /**
   * Règle visible, ou 404.
   *
   * Une règle globale est visible de tous — elle s'applique à tous. Les autres
   * suivent la portée de leur unité ou de leur véhicule.
   */
  async function visibleRule(req: Request, id: string): Promise<AlertRuleRow> {
    const scope = await sessionOf(req).scope();
    const rule = await deps.repository.findRule(id);

    if (rule === null) throw notFound('ressource introuvable', `règle inconnue : ${id}`);

    await assertRuleScope(scope, rule.scopeUnitId, rule.scopeVehicleId);

    return rule;
  }

  return router;
}
