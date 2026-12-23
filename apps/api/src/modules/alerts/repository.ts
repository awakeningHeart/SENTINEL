// Alertes et règles d'alerte (TASKS.md 3.7).
//
// Écrit avec le client Prisma et non en SQL brut : ni `alerts` ni `alert_rules`
// ne portent de colonne PostGIS. La position qui a déclenché une alerte est
// rangée dans `context`, figée au moment du déclenchement — une alerte doit
// rester relisible même si la zone qui l'a produite est modifiée ensuite.
//
// Le filtrage par portée passe par la relation vers le véhicule : `alerts` n'a
// pas d'unité propre, elle en hérite. `unitScopeFilter` s'applique donc au
// véhicule imbriqué, jamais après coup en mémoire (TASKS.md 2.4).

import { getDb } from '@sentinel/db';
import type { Prisma } from '@sentinel/db';
import type { AlertStatus, AlertType, Severity } from '@sentinel/shared';

import { unitScopeArray, unitScopeFilter } from '../scope/visible-units';
import type { UnitScope } from '../scope/visible-units';

export type AlertRow = {
  id: string;
  type: AlertType;
  vehicleId: string;
  severity: Severity;
  status: AlertStatus;
  triggeredAt: Date;
  context: unknown;
  ackById: string | null;
  ackAt: Date | null;
  resolvedAt: Date | null;
  resolution: string | null;
};

export type AlertsFilters = {
  status?: AlertStatus | undefined;
  severity?: Severity | undefined;
  type?: AlertType | undefined;
  vehicleId?: string | undefined;
  from?: Date | undefined;
  to?: Date | undefined;
  before?: Date | undefined;
  limit: number;
};

export type AlertRuleRow = {
  id: string;
  type: AlertType;
  scopeUnitId: string | null;
  scopeVehicleId: string | null;
  params: unknown;
  isEnabled: boolean;
  createdAt: Date;
  updatedAt: Date;
};

export type CreateAlertRuleRecord = {
  type: AlertType;
  scopeUnitId: string | null;
  scopeVehicleId: string | null;
  params: Prisma.InputJsonValue;
  isEnabled: boolean;
};

export type UpdateAlertRuleRecord = {
  params?: Prisma.InputJsonValue | undefined;
  isEnabled?: boolean | undefined;
};

export type AlertsRepository = {
  list(scope: UnitScope, filters: AlertsFilters): Promise<AlertRow[]>;
  /** Alerte par identifiant, **sans** filtre de portée : l'appelant décide. */
  find(id: string): Promise<AlertRow | null>;
  /**
   * Acquitte l'alerte si elle est encore active.
   *
   * `null` si elle ne l'est plus : un second opérateur est passé avant. La garde
   * est portée par la clause `where`, pas par une lecture préalable — deux
   * acquittements simultanés se recouvriraient sinon, et le journal attribuerait
   * l'acte au perdant.
   */
  acknowledge(id: string, userId: string, at: Date): Promise<AlertRow | null>;
  /** Clôt l'alerte, depuis n'importe quel état non résolu. */
  resolve(id: string, resolution: string, at: Date): Promise<AlertRow | null>;

  listRules(scope: UnitScope, type?: AlertType): Promise<AlertRuleRow[]>;
  findRule(id: string): Promise<AlertRuleRow | null>;
  createRule(record: CreateAlertRuleRecord): Promise<AlertRuleRow>;
  updateRule(id: string, record: UpdateAlertRuleRecord): Promise<AlertRuleRow | null>;
  removeRule(id: string): Promise<boolean>;
};

const ALERT_FIELDS = {
  id: true,
  type: true,
  vehicleId: true,
  severity: true,
  status: true,
  triggeredAt: true,
  context: true,
  ackById: true,
  ackAt: true,
  resolvedAt: true,
  resolution: true,
} as const;

const RULE_FIELDS = {
  id: true,
  type: true,
  scopeUnitId: true,
  scopeVehicleId: true,
  params: true,
  isEnabled: true,
  createdAt: true,
  updatedAt: true,
} as const;

export function createAlertsRepository(): AlertsRepository {
  const db = getDb();

  return {
    list(scope, filters): Promise<AlertRow[]> {
      return db.alert.findMany({
        where: {
          // La portée s'applique au véhicule porteur : une alerte n'a pas
          // d'unité, elle en hérite.
          vehicle: unitScopeFilter(scope),
          ...(filters.status === undefined ? {} : { status: filters.status }),
          ...(filters.severity === undefined ? {} : { severity: filters.severity }),
          ...(filters.type === undefined ? {} : { type: filters.type }),
          ...(filters.vehicleId === undefined ? {} : { vehicleId: filters.vehicleId }),
          ...(filters.from === undefined && filters.to === undefined && filters.before === undefined
            ? {}
            : {
                triggeredAt: {
                  ...(filters.from === undefined ? {} : { gte: filters.from }),
                  ...(filters.to === undefined ? {} : { lte: filters.to }),
                  ...(filters.before === undefined ? {} : { lt: filters.before }),
                },
              }),
        },
        // Les plus récentes d'abord : c'est l'ordre de la console d'alertes.
        orderBy: [{ triggeredAt: 'desc' }, { id: 'desc' }],
        take: filters.limit,
        select: ALERT_FIELDS,
      });
    },

    find(id): Promise<AlertRow | null> {
      return db.alert.findUnique({ where: { id }, select: ALERT_FIELDS });
    },

    async acknowledge(id, userId, at): Promise<AlertRow | null> {
      const updated = await db.alert.updateMany({
        where: { id, status: 'ACTIVE' },
        data: { status: 'ACQUITTEE', ackById: userId, ackAt: at },
      });

      return updated.count === 0
        ? null
        : db.alert.findUnique({ where: { id }, select: ALERT_FIELDS });
    },

    async resolve(id, resolution, at): Promise<AlertRow | null> {
      // Depuis `ACTIVE` comme depuis `ACQUITTEE` : une alerte peut être réglée
      // sans avoir été acquittée d'abord, et l'imposer ferait cliquer deux fois
      // pour rien pendant un incident.
      const updated = await db.alert.updateMany({
        where: { id, status: { in: ['ACTIVE', 'ACQUITTEE'] } },
        data: { status: 'RESOLUE', resolvedAt: at, resolution },
      });

      return updated.count === 0
        ? null
        : db.alert.findUnique({ where: { id }, select: ALERT_FIELDS });
    },

    listRules(scope, type): Promise<AlertRuleRow[]> {
      const unitIds = unitScopeArray(scope);

      return db.alertRule.findMany({
        where: {
          ...(type === undefined ? {} : { type }),
          // Portée totale : aucune restriction. La poser quand même sous forme
          // d'un `OR` toujours vrai ferait payer une jointure inutile.
          ...(unitIds === null
            ? {}
            : {
                // Une règle globale s'applique à tous : elle est donc visible de
                // tous, comme une zone sans unité. Une règle par véhicule suit la
                // portée de son véhicule — d'où la jointure, `alert_rules` ne
                // portant pas d'unité dans ce cas.
                OR: [
                  { scopeUnitId: null, scopeVehicleId: null },
                  { scopeUnitId: { in: unitIds } },
                  { scopeVehicle: { unitId: { in: unitIds } } },
                ],
              }),
        },
        orderBy: [{ type: 'asc' }, { createdAt: 'asc' }],
        select: RULE_FIELDS,
      });
    },

    findRule(id): Promise<AlertRuleRow | null> {
      return db.alertRule.findUnique({ where: { id }, select: RULE_FIELDS });
    },

    createRule(record): Promise<AlertRuleRow> {
      return db.alertRule.create({ data: record, select: RULE_FIELDS });
    },

    async updateRule(id, record): Promise<AlertRuleRow | null> {
      const updated = await db.alertRule.updateMany({
        where: { id },
        data: {
          ...(record.params === undefined ? {} : { params: record.params }),
          ...(record.isEnabled === undefined ? {} : { isEnabled: record.isEnabled }),
        },
      });

      return updated.count === 0
        ? null
        : db.alertRule.findUnique({ where: { id }, select: RULE_FIELDS });
    },

    async removeRule(id): Promise<boolean> {
      const deleted = await db.alertRule.deleteMany({ where: { id } });

      return deleted.count > 0;
    },
  };
}
