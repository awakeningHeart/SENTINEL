// Dépôts en mémoire des modules métier.
//
// Ils remplacent **uniquement** le SQL. Routeurs, middlewares, validation Zod,
// mise en forme des réponses et gestionnaire d'erreurs restent le code de
// production : c'est ce que la matrice de TASKS.md 3.9 doit éprouver.
//
// Le filtrage de portée y est réimplémenté à la main, en mémoire, ce qui
// mériterait une objection — un faux dépôt qui filtre correctement ne prouve
// rien du `WHERE` réel. La réponse est ailleurs : le cloisonnement sur de vraies
// lignes est vérifié dans les `*.db.test.ts`, où c'est le SQL de production qui
// tourne. Ici, le filtre existe pour que les cas de test parlent d'une flotte
// vraisemblable, pas pour tenir la garantie.

import { Duplicate } from '../../src/modules/admin/repository';
import type {
  CreateDeviceRecord,
  CreateUserRecord,
  CreateVehicleRecord,
  DeviceRow,
  DirectoryRepository,
  UnitRow,
  UpdateUserRecord,
  UpdateVehicleRecord,
  UserRow,
  VehicleRow as DirectoryVehicleRow,
} from '../../src/modules/admin/repository';
import type {
  AnnotationRow,
  AnnotationsRepository,
  CreateAnnotationRecord,
  UpdateAnnotationRecord,
} from '../../src/modules/annotations/repository';
import type { UnitScope } from '../../src/modules/scope/visible-units';
import { isUnitVisible } from '../../src/modules/scope/visible-units';
import type { FleetRepository, FleetRow, VehicleRecord } from '../../src/modules/fleet/repository';
import type {
  PositionCursor,
  PositionRow,
  PositionsPageResult,
  PositionsRepository,
  StatsRow,
  StopRow,
  Window,
} from '../../src/modules/positions/repository';
import type {
  CreateGeofenceRecord,
  GeofenceRow,
  GeofencesRepository,
  UpdateGeofenceRecord,
} from '../../src/modules/geofences/repository';
import { InvalidGeometry } from '../../src/modules/geofences/repository';
import type { HealthRepository, HealthSnapshot } from '../../src/modules/admin/health';
import type { AlertRow, AlertRuleRow, AlertsRepository } from '../../src/modules/alerts/repository';
import type { MessageRow, MessagesRepository } from '../../src/modules/messages/repository';
import type { RealtimeRepository, SyncRow } from '../../src/realtime/repository';
import type { FixtureVehicle } from './fixtures';
import { VEHICLES } from './fixtures';
import { UNIT_TREE } from './units';

/** Dernière position d'un véhicule dans le jeu en mémoire. */
export type FakeLastPosition = {
  vehicleId: string;
  lat: number;
  lon: number;
  deviceTime: string;
  serverTime: string;
  speedKmh?: number | null;
  headingDeg?: number | null;
  batteryPct?: number | null;
  ignition?: boolean | null;
};

function toFleetRow(vehicle: FixtureVehicle, position: FakeLastPosition | undefined): FleetRow {
  return {
    vehicleId: vehicle.id,
    callSign: vehicle.callSign,
    type: vehicle.type,
    unitId: vehicle.unitId,
    maxSpeedKmh: vehicle.maxSpeedKmh,
    isActive: vehicle.isActive,
    deviceTime: position ? new Date(position.deviceTime) : null,
    serverTime: position ? new Date(position.serverTime) : null,
    lat: position?.lat ?? null,
    lon: position?.lon ?? null,
    speedKmh: position?.speedKmh ?? null,
    headingDeg: position?.headingDeg ?? null,
    batteryPct: position?.batteryPct ?? null,
    ignition: position?.ignition ?? null,
  };
}

export function createFakeFleetRepository(
  positions: FakeLastPosition[] = [],
  vehicles: FixtureVehicle[] = VEHICLES,
): FleetRepository {
  const byVehicle = new Map(positions.map((position) => [position.vehicleId, position]));

  return {
    snapshot(scope: UnitScope): Promise<FleetRow[]> {
      const rows = vehicles
        .filter((vehicle) => isUnitVisible(scope, vehicle.unitId))
        // Même tri que la requête réelle : un test qui lit `vehicles[0]`
        // vérifierait sinon un ordre que la production ne garantit pas.
        .sort((left, right) => left.callSign.localeCompare(right.callSign))
        .map((vehicle) => toFleetRow(vehicle, byVehicle.get(vehicle.id)));

      return Promise.resolve(rows);
    },

    findVehicle(vehicleId: string): Promise<VehicleRecord | null> {
      // Sans filtre de portée, comme le dépôt réel : c'est l'appelant qui
      // tranche la visibilité, et un faux qui filtrerait ici masquerait un
      // routeur ayant oublié de le faire.
      const vehicle = vehicles.find((candidate) => candidate.id === vehicleId);

      return Promise.resolve(vehicle ?? null);
    },
  };
}

/** Une position du jeu d'historique en mémoire. */
export type FakePosition = {
  vehicleId: string;
  deviceTime: string;
  lat: number;
  lon: number;
  serverTime?: string;
  deviceId?: string;
  speedKmh?: number | null;
  headingDeg?: number | null;
  hdop?: number | null;
  batteryPct?: number | null;
  ignition?: boolean | null;
  seq?: number | null;
};

const DEFAULT_DEVICE = 'dddddddd-0001-4000-8000-000000000001';

/** Une ligne enrichie des deux colonnes que la réponse ne porte pas : véhicule et terminal. */
type IndexedRow = PositionRow & { deviceId: string; vehicleId: string };

function toPositionRow(position: FakePosition): IndexedRow {
  return {
    vehicleId: position.vehicleId,
    deviceTime: new Date(position.deviceTime),
    serverTime: new Date(position.serverTime ?? position.deviceTime),
    lat: position.lat,
    lon: position.lon,
    speedKmh: position.speedKmh ?? null,
    headingDeg: position.headingDeg ?? null,
    hdop: position.hdop ?? null,
    batteryPct: position.batteryPct ?? null,
    ignition: position.ignition ?? null,
    seq: position.seq ?? null,
    deviceId: position.deviceId ?? DEFAULT_DEVICE,
  };
}

/**
 * Dépôt d'historique en mémoire.
 *
 * Il reproduit ce dont dépend la **correction du routeur** : l'ordre de tri, le
 * curseur strictement croissant, la borne de fenêtre fermée aux deux extrémités,
 * et le fait qu'une page rende au plus `limit` lignes. Tout ce qui relève de
 * PostGIS — simplification de Douglas-Peucker, `ST_Length`, détection d'arrêts —
 * est ici réduit à sa signature : ces calculs sont éprouvés dans
 * `positions.db.test.ts`, contre le vrai moteur, parce qu'une réimplémentation
 * en JavaScript ne dirait rien du SQL qui tourne en production.
 */
export function createFakePositionsRepository(positions: FakePosition[] = []): PositionsRepository {
  const rows = positions
    .map(toPositionRow)
    .sort(
      (left, right) =>
        left.deviceTime.getTime() - right.deviceTime.getTime() ||
        left.deviceId.localeCompare(right.deviceId),
    );

  // Fenêtre fermée aux deux bornes, comme le `WHERE` réel : un test qui vise
  // exactement le premier ou le dernier point ne doit pas dépendre de la
  // convention choisie ici.
  const inWindow = (window: Window): IndexedRow[] =>
    rows.filter(
      (row) =>
        row.vehicleId === window.vehicleId &&
        row.deviceTime >= window.from &&
        row.deviceTime <= window.to,
    );

  const strip = ({ deviceId: _deviceId, vehicleId: _vehicleId, ...row }: IndexedRow): PositionRow =>
    row;

  return {
    count(window: Window): Promise<number> {
      return Promise.resolve(inWindow(window).length);
    },

    page(
      window: Window,
      limit: number,
      cursor: PositionCursor | null,
    ): Promise<PositionsPageResult> {
      const after = inWindow(window).filter(
        (row) =>
          cursor === null ||
          row.deviceTime.getTime() > cursor.deviceTime.getTime() ||
          (row.deviceTime.getTime() === cursor.deviceTime.getTime() &&
            row.deviceId > cursor.deviceId),
      );

      const page = after.slice(0, limit);
      const last = page.at(-1);

      return Promise.resolve({
        rows: page.map(strip),
        next:
          after.length > limit && last
            ? { deviceTime: last.deviceTime, deviceId: last.deviceId }
            : null,
      });
    },

    /** Un point sur deux : assez pour distinguer une trace réduite d'une trace exacte. */
    simplified(window: Window): Promise<PositionRow[]> {
      return Promise.resolve(
        inWindow(window)
          .filter((_row, index) => index % 2 === 0)
          .map(strip),
      );
    },

    stats(window: Window): Promise<StatsRow> {
      const found = inWindow(window);
      const speeds = found
        .map((row) => row.speedKmh)
        .filter((speed): speed is number => speed !== null);

      return Promise.resolve({
        pointCount: found.length,
        firstAt: found[0]?.deviceTime ?? null,
        lastAt: found.at(-1)?.deviceTime ?? null,
        // Valeur arbitraire mais stable : la vraie distance géodésique est
        // vérifiée contre PostGIS.
        distanceM: found.length === 0 ? 0 : (found.length - 1) * 100,
        avgSpeedKmh:
          speeds.length === 0
            ? null
            : speeds.reduce((sum, speed) => sum + speed, 0) / speeds.length,
        maxSpeedKmh: speeds.length === 0 ? null : Math.max(...speeds),
      });
    },

    stops(window: Window, maxSpeedKmh: number, minDurationMs: number): Promise<StopRow[]> {
      const found = inWindow(window);
      const slow = found.filter((row) => row.speedKmh !== null && row.speedKmh < maxSpeedKmh);
      const first = slow[0];
      const last = slow.at(-1);

      if (
        !first ||
        !last ||
        last.deviceTime.getTime() - first.deviceTime.getTime() < minDurationMs
      ) {
        return Promise.resolve([]);
      }

      return Promise.resolve([
        { from: first.deviceTime, to: last.deviceTime, lat: first.lat, lon: first.lon },
      ]);
    },

    async *stream(window: Window, chunkSize: number): AsyncIterable<PositionRow> {
      const found = inWindow(window);

      // Le découpage est reproduit tel quel : c'est lui qui met à l'épreuve la
      // reprise du curseur entre deux tranches d'un export.
      for (let offset = 0; offset < found.length; offset += chunkSize) {
        for (const row of found.slice(offset, offset + chunkSize)) {
          yield await Promise.resolve(strip(row));
        }
      }
    },
  };
}

/** Une zone du jeu en mémoire, telle qu'un test la déclare. */
export type FakeGeofence = {
  id: string;
  name: string;
  kind: GeofenceRow['kind'];
  unitId: string | null;
  isActive?: boolean;
  /** Tracé rendu au client. Un carré par défaut, la forme importe peu ici. */
  shape?: string;
};

const SQUARE = JSON.stringify({
  type: 'Polygon',
  coordinates: [
    [
      [2.0, 13.4],
      [2.2, 13.4],
      [2.2, 13.6],
      [2.0, 13.6],
      [2.0, 13.4],
    ],
  ],
});

/**
 * Tracé que le faux dépôt refuse, comme le ferait `ST_IsValid`.
 *
 * Un « nœud papillon » : deux triangles se touchant en un point, la forme
 * canonique de l'auto-intersection. Le vrai refus est prononcé par PostGIS et
 * vérifié dans `geofences.db.test.ts` ; ici, il n'y a qu'à s'assurer que le
 * routeur traduit ce refus en 422 avec son motif.
 */
export const SELF_INTERSECTING = {
  type: 'Polygon' as const,
  coordinates: [
    [
      [2.0, 13.4],
      [2.2, 13.6],
      [2.2, 13.4],
      [2.0, 13.6],
      [2.0, 13.4],
    ] as [number, number][],
  ],
};

function isSelfIntersecting(shape: CreateGeofenceRecord['shape']): boolean {
  return (
    shape.type === 'Polygon' &&
    JSON.stringify(shape.coordinates) === JSON.stringify(SELF_INTERSECTING.coordinates)
  );
}

let geofenceCounter = 0;

export function createFakeGeofencesRepository(seeds: FakeGeofence[] = []): GeofencesRepository {
  const zones = new Map<string, GeofenceRow>();

  const toRow = (seed: FakeGeofence): GeofenceRow => ({
    id: seed.id,
    name: seed.name,
    kind: seed.kind,
    unitId: seed.unitId,
    isActive: seed.isActive ?? true,
    createdById: '99999999-0002-4000-8000-000000000002',
    createdAt: new Date('2026-08-01T08:00:00.000Z'),
    shape: seed.shape ?? SQUARE,
    areaM2: 4_000_000,
  });

  for (const seed of seeds) zones.set(seed.id, toRow(seed));

  return {
    list(scope, filters): Promise<GeofenceRow[]> {
      // Une zone sans unité est visible de tous : c'est la règle que le SQL
      // exprime par `unit_id IS NULL OR unit_id IN (...)`.
      const rows = [...zones.values()]
        .filter((row) => row.unitId === null || isUnitVisible(scope, row.unitId))
        .filter((row) => filters.kind === undefined || row.kind === filters.kind)
        .filter((row) => filters.includeInactive || row.isActive)
        .sort((left, right) => left.name.localeCompare(right.name));

      return Promise.resolve(rows);
    },

    find(id): Promise<GeofenceRow | null> {
      return Promise.resolve(zones.get(id) ?? null);
    },

    create(record: CreateGeofenceRecord): Promise<GeofenceRow> {
      if (isSelfIntersecting(record.shape)) {
        return Promise.reject(new InvalidGeometry('Self-intersection'));
      }

      geofenceCounter += 1;
      const row: GeofenceRow = {
        id: `bbbbbbbb-${String(geofenceCounter).padStart(4, '0')}-4000-8000-000000000001`,
        name: record.name,
        kind: record.kind,
        unitId: record.unitId,
        isActive: true,
        createdById: record.createdById,
        createdAt: new Date('2026-08-12T10:00:00.000Z'),
        // Un cercle ressort en polygone, comme après `ST_Buffer` : c'est la
        // propriété que le routeur annonce au client.
        shape: record.shape.type === 'Circle' ? SQUARE : JSON.stringify(record.shape),
        areaM2: 4_000_000,
      };

      zones.set(row.id, row);

      return Promise.resolve(row);
    },

    update(id, record: UpdateGeofenceRecord): Promise<GeofenceRow | null> {
      const existing = zones.get(id);
      if (existing === undefined) return Promise.resolve(null);

      if (record.shape !== undefined && isSelfIntersecting(record.shape)) {
        return Promise.reject(new InvalidGeometry('Self-intersection'));
      }

      const updated: GeofenceRow = {
        ...existing,
        ...(record.name === undefined ? {} : { name: record.name }),
        ...(record.kind === undefined ? {} : { kind: record.kind }),
        ...(record.isActive === undefined ? {} : { isActive: record.isActive }),
        ...(record.shape === undefined
          ? {}
          : { shape: record.shape.type === 'Circle' ? SQUARE : JSON.stringify(record.shape) }),
      };

      zones.set(id, updated);

      return Promise.resolve(updated);
    },

    remove(id): Promise<boolean> {
      return Promise.resolve(zones.delete(id));
    },
  };
}

/** Un message du jeu en mémoire, tel qu'un test le déclare. */
export type FakeMessage = {
  id: string;
  code: MessageRow['code'];
  direction: MessageRow['direction'];
  deviceTime: string;
  body?: string | null;
  vehicleId?: string | null;
  targetUnitId?: string | null;
  senderUserId?: string | null;
  status?: MessageRow['status'];
  lat?: number | null;
  lon?: number | null;
};

function toMessageRow(message: FakeMessage): MessageRow {
  return {
    id: message.id,
    code: message.code,
    body: message.body ?? null,
    direction: message.direction,
    vehicleId: message.vehicleId ?? null,
    senderUserId: message.senderUserId ?? null,
    targetUnitId: message.targetUnitId ?? null,
    deviceTime: new Date(message.deviceTime),
    serverTime: new Date(message.deviceTime),
    lat: message.lat ?? null,
    lon: message.lon ?? null,
    status: message.status ?? 'ENVOYE',
    readAt: null,
    handledAt: null,
  };
}

/**
 * Dépôt de messagerie en mémoire.
 *
 * La visibilité y est reproduite dans ses **deux** branches, y compris la
 * remontée vers les unités supérieures : c'est la règle la moins évidente du
 * module — une diffusion générale est adressée au-dessus du lecteur, pas dans sa
 * portée — et un faux qui l'omettrait laisserait passer un routeur qui l'oublie.
 * L'arbre est celui du harnais (`UNIT_TREE`), parcouru à l'envers.
 */
export function createFakeMessagesRepository(seeds: FakeMessage[] = []): MessagesRepository {
  const messages = new Map<string, MessageRow>(
    seeds.map((seed) => [seed.id, toMessageRow(seed)] as const),
  );

  const vehicleUnit = (vehicleId: string): string | undefined =>
    VEHICLES.find((vehicle) => vehicle.id === vehicleId)?.unitId;

  /** Unités dont dépend le lecteur, lui-même compris. */
  const ancestorsOf = (unitId: string): string[] => {
    const ancestors = [unitId];

    for (const [root, subtree] of Object.entries(UNIT_TREE)) {
      if (root !== unitId && subtree.includes(unitId)) ancestors.push(root);
    }

    return ancestors;
  };

  const isVisible = (row: MessageRow, scope: UnitScope, readerUnitId: string): boolean => {
    if (scope.all) return true;

    if (row.vehicleId !== null) {
      const unitId = vehicleUnit(row.vehicleId);

      return unitId !== undefined && isUnitVisible(scope, unitId);
    }

    if (row.targetUnitId !== null) {
      return (
        isUnitVisible(scope, row.targetUnitId) ||
        ancestorsOf(readerUnitId).includes(row.targetUnitId)
      );
    }

    return false;
  };

  let counter = 0;

  return {
    list(scope, readerUnitId, filters): Promise<MessageRow[]> {
      const rows = [...messages.values()]
        .filter((row) => isVisible(row, scope, readerUnitId))
        .filter((row) => filters.vehicleId === undefined || row.vehicleId === filters.vehicleId)
        .filter((row) => filters.status === undefined || row.status === filters.status)
        .filter((row) => filters.code === undefined || row.code === filters.code)
        .filter((row) => filters.from === undefined || row.deviceTime >= filters.from)
        .filter((row) => filters.to === undefined || row.deviceTime <= filters.to)
        .filter((row) => filters.before === undefined || row.deviceTime < filters.before)
        // Le fil descend dans le temps : le plus récent d'abord.
        .sort((left, right) => right.deviceTime.getTime() - left.deviceTime.getTime())
        .slice(0, filters.limit);

      return Promise.resolve(rows);
    },

    find(id): Promise<MessageRow | null> {
      return Promise.resolve(messages.get(id) ?? null);
    },

    create(record): Promise<MessageRow> {
      counter += 1;
      const row: MessageRow = {
        id: `eeeeeeee-${String(counter).padStart(4, '0')}-4000-8000-000000000001`,
        code: record.code,
        body: record.body,
        direction: 'PC_VERS_VEHICULE',
        vehicleId: record.vehicleId,
        senderUserId: record.senderUserId,
        targetUnitId: record.targetUnitId,
        deviceTime: record.sentAt,
        serverTime: record.sentAt,
        lat: null,
        lon: null,
        status: 'ENVOYE',
        readAt: null,
        handledAt: null,
      };

      messages.set(row.id, row);

      return Promise.resolve(row);
    },

    advance(id, from, to, at): Promise<MessageRow | null> {
      const existing = messages.get(id);
      // Garde conditionnelle, comme le `WHERE status = ...` réel : c'est elle qui
      // règle la course entre deux opérateurs acquittant le même message.
      if (existing === undefined || existing.status !== from) return Promise.resolve(null);

      const updated: MessageRow = {
        ...existing,
        status: to,
        readAt: existing.readAt ?? (to === 'LU' || to === 'TRAITE' ? at : null),
        handledAt: existing.handledAt ?? (to === 'TRAITE' ? at : null),
      };

      messages.set(id, updated);

      return Promise.resolve(updated);
    },
  };
}

/** Une alerte du jeu en mémoire. */
export type FakeAlert = {
  id: string;
  type: AlertRow['type'];
  vehicleId: string;
  severity: AlertRow['severity'];
  triggeredAt: string;
  status?: AlertRow['status'];
  context?: unknown;
};

/** Une règle du jeu en mémoire. */
export type FakeAlertRule = {
  id: string;
  type: AlertRuleRow['type'];
  params: unknown;
  scopeUnitId?: string | null;
  scopeVehicleId?: string | null;
  isEnabled?: boolean;
};

/**
 * Dépôt d'alertes en mémoire.
 *
 * La portée y suit le véhicule porteur — une alerte n'a pas d'unité, elle en
 * hérite — et les gardes conditionnelles d'acquittement et de résolution sont
 * reproduites : ce sont elles qui décident à qui l'acte est attribué quand deux
 * opérateurs cliquent en même temps.
 */
export function createFakeAlertsRepository(
  alerts: FakeAlert[] = [],
  rules: FakeAlertRule[] = [],
): AlertsRepository {
  const rows = new Map<string, AlertRow>(
    alerts.map((alert) => [
      alert.id,
      {
        id: alert.id,
        type: alert.type,
        vehicleId: alert.vehicleId,
        severity: alert.severity,
        status: alert.status ?? 'ACTIVE',
        triggeredAt: new Date(alert.triggeredAt),
        context: alert.context ?? {},
        ackById: null,
        ackAt: null,
        resolvedAt: null,
        resolution: null,
      },
    ]),
  );

  const ruleRows = new Map<string, AlertRuleRow>(
    rules.map((rule) => [
      rule.id,
      {
        id: rule.id,
        type: rule.type,
        scopeUnitId: rule.scopeUnitId ?? null,
        scopeVehicleId: rule.scopeVehicleId ?? null,
        params: rule.params,
        isEnabled: rule.isEnabled ?? true,
        createdAt: new Date('2026-08-01T08:00:00.000Z'),
        updatedAt: new Date('2026-08-01T08:00:00.000Z'),
      },
    ]),
  );

  const vehicleUnit = (vehicleId: string | null): string | undefined =>
    vehicleId === null ? undefined : VEHICLES.find((vehicle) => vehicle.id === vehicleId)?.unitId;

  const alertVisible = (row: AlertRow, scope: UnitScope): boolean => {
    const unitId = vehicleUnit(row.vehicleId);

    return unitId !== undefined && isUnitVisible(scope, unitId);
  };

  const ruleVisible = (rule: AlertRuleRow, scope: UnitScope): boolean => {
    if (rule.scopeUnitId === null && rule.scopeVehicleId === null) return true;
    if (rule.scopeUnitId !== null) return isUnitVisible(scope, rule.scopeUnitId);

    const unitId = vehicleUnit(rule.scopeVehicleId);

    return unitId !== undefined && isUnitVisible(scope, unitId);
  };

  let counter = 0;

  return {
    list(scope, filters): Promise<AlertRow[]> {
      const found = [...rows.values()]
        .filter((row) => alertVisible(row, scope))
        .filter((row) => filters.status === undefined || row.status === filters.status)
        .filter((row) => filters.severity === undefined || row.severity === filters.severity)
        .filter((row) => filters.type === undefined || row.type === filters.type)
        .filter((row) => filters.vehicleId === undefined || row.vehicleId === filters.vehicleId)
        .filter((row) => filters.from === undefined || row.triggeredAt >= filters.from)
        .filter((row) => filters.to === undefined || row.triggeredAt <= filters.to)
        .filter((row) => filters.before === undefined || row.triggeredAt < filters.before)
        .sort((left, right) => right.triggeredAt.getTime() - left.triggeredAt.getTime())
        .slice(0, filters.limit);

      return Promise.resolve(found);
    },

    find(id): Promise<AlertRow | null> {
      return Promise.resolve(rows.get(id) ?? null);
    },

    acknowledge(id, userId, at): Promise<AlertRow | null> {
      const existing = rows.get(id);
      if (existing === undefined || existing.status !== 'ACTIVE') return Promise.resolve(null);

      const updated: AlertRow = { ...existing, status: 'ACQUITTEE', ackById: userId, ackAt: at };
      rows.set(id, updated);

      return Promise.resolve(updated);
    },

    resolve(id, resolution, at): Promise<AlertRow | null> {
      const existing = rows.get(id);
      if (existing === undefined || existing.status === 'RESOLUE') return Promise.resolve(null);

      const updated: AlertRow = { ...existing, status: 'RESOLUE', resolvedAt: at, resolution };
      rows.set(id, updated);

      return Promise.resolve(updated);
    },

    listRules(scope, type): Promise<AlertRuleRow[]> {
      const found = [...ruleRows.values()]
        .filter((rule) => ruleVisible(rule, scope))
        .filter((rule) => type === undefined || rule.type === type)
        .sort((left, right) => left.type.localeCompare(right.type));

      return Promise.resolve(found);
    },

    findRule(id): Promise<AlertRuleRow | null> {
      return Promise.resolve(ruleRows.get(id) ?? null);
    },

    createRule(record): Promise<AlertRuleRow> {
      counter += 1;
      const rule: AlertRuleRow = {
        id: `abababab-${String(counter).padStart(4, '0')}-4000-8000-000000000001`,
        type: record.type,
        scopeUnitId: record.scopeUnitId,
        scopeVehicleId: record.scopeVehicleId,
        params: record.params,
        isEnabled: record.isEnabled,
        createdAt: new Date('2026-08-12T10:00:00.000Z'),
        updatedAt: new Date('2026-08-12T10:00:00.000Z'),
      };

      ruleRows.set(rule.id, rule);

      return Promise.resolve(rule);
    },

    updateRule(id, record): Promise<AlertRuleRow | null> {
      const existing = ruleRows.get(id);
      if (existing === undefined) return Promise.resolve(null);

      const updated: AlertRuleRow = {
        ...existing,
        ...(record.params === undefined ? {} : { params: record.params }),
        ...(record.isEnabled === undefined ? {} : { isEnabled: record.isEnabled }),
        updatedAt: new Date('2026-08-12T10:00:00.000Z'),
      };

      ruleRows.set(id, updated);

      return Promise.resolve(updated);
    },

    removeRule(id): Promise<boolean> {
      return Promise.resolve(ruleRows.delete(id));
    },
  };
}

/**
 * Relevé de santé en mémoire.
 *
 * Les valeurs sont arbitraires mais **cohérentes entre elles** — plus de
 * terminaux au total que d'actifs, un dernier rebut antérieur à maintenant : le
 * routeur en déduit le nombre de silencieux et un débit, et un jeu incohérent
 * ferait passer un calcul faux pour un résultat plausible.
 */
export function createFakeHealthRepository(
  overrides: Partial<HealthSnapshot> = {},
): HealthRepository {
  return {
    snapshot(): Promise<HealthSnapshot> {
      return Promise.resolve({
        sizeBytes: 128 * 1_024 * 1_024,
        estimatedPositions: 1_234_567,
        devicesTotal: 12,
        devicesActive: 9,
        devicesRevoked: 1,
        positionsInWindow: 300,
        lastPositionAt: new Date('2026-08-12T09:59:30.000Z'),
        deadLetterTotal: 7,
        deadLetterLast24h: 2,
        deadLetterLastAt: new Date('2026-08-12T08:00:00.000Z'),
        ...overrides,
      });
    },
  };
}

/** Dépôt de santé qui échoue : la base est injoignable. */
export function createFailingHealthRepository(): HealthRepository {
  return {
    snapshot: () => Promise.reject(new Error('connexion refusée')),
  };
}

/**
 * Dépôt de la couche temps réel (phase 4).
 *
 * Reprend le même jeu de véhicules que les autres faux : le cloisonnement
 * éprouvé sur le flux Socket.IO parle alors de la même flotte que celui éprouvé
 * sur les routes REST, et un test peut affirmer qu'un opérateur de Niamey ne
 * reçoit ni `NIA-01` par une voie ni `TIL-01` par l'autre.
 */
export function createFakeRealtimeRepository(
  positions: FakeLastPosition[] = [],
  vehicles: FixtureVehicle[] = VEHICLES,
): RealtimeRepository {
  const byVehicle = new Map(vehicles.map((vehicle) => [vehicle.id, vehicle]));

  return {
    unitOfVehicles(vehicleIds: readonly string[]): Promise<Map<string, string>> {
      const found = new Map<string, string>();

      for (const vehicleId of vehicleIds) {
        const vehicle = byVehicle.get(vehicleId);
        // Un identifiant inconnu reste absent de la table, comme en base :
        // c'est ce qui fait qu'une position orpheline n'est diffusée nulle part.
        if (vehicle) found.set(vehicleId, vehicle.unitId);
      }

      return Promise.resolve(found);
    },

    positionsSince(scope: UnitScope, since: Date): Promise<SyncRow[]> {
      const rows = positions
        .filter((position) => {
          const vehicle = byVehicle.get(position.vehicleId);
          return (
            vehicle !== undefined &&
            isUnitVisible(scope, vehicle.unitId) &&
            Date.parse(position.serverTime) > since.getTime()
          );
        })
        .map((position) => ({
          vehicleId: position.vehicleId,
          lat: position.lat,
          lon: position.lon,
          speedKmh: position.speedKmh ?? null,
          headingDeg: position.headingDeg ?? null,
          deviceTime: new Date(position.deviceTime),
          serverTime: new Date(position.serverTime),
        }))
        .sort((left, right) => left.serverTime.getTime() - right.serverTime.getTime());

      return Promise.resolve(rows);
    },
  };
}

/** Une annotation du jeu en mémoire, telle qu'un test la déclare. */
export type FakeAnnotation = {
  id: string;
  kind: AnnotationRow['kind'];
  label: string;
  unitId: string;
  authorId: string;
  authorName?: string;
  expiresAt?: Date | null;
  geometry?: string;
};

const MARKER = JSON.stringify({ type: 'Point', coordinates: [2.1, 13.5] });

let annotationCounter = 0;

/**
 * Dépôt d'annotations en mémoire.
 *
 * L'expiration y est comparée à l'horloge de la machine, comme le `now()` du
 * SQL réel : c'est la propriété qui compte pour les routes — une annotation
 * échue sort de la liste par défaut et revient avec `includeExpired`.
 */
export function createFakeAnnotationsRepository(
  seeds: FakeAnnotation[] = [],
): AnnotationsRepository {
  const notes = new Map<string, AnnotationRow>();

  const toRow = (seed: FakeAnnotation): AnnotationRow => ({
    id: seed.id,
    kind: seed.kind,
    label: seed.label,
    geometry: seed.geometry ?? MARKER,
    unitId: seed.unitId,
    authorId: seed.authorId,
    authorName: seed.authorName ?? 'Auteur de démonstration',
    expiresAt: seed.expiresAt ?? null,
    createdAt: new Date('2026-08-01T08:00:00.000Z'),
  });

  for (const seed of seeds) notes.set(seed.id, toRow(seed));

  return {
    list(scope, filters): Promise<AnnotationRow[]> {
      const now = Date.now();

      const rows = [...notes.values()]
        .filter((row) => isUnitVisible(scope, row.unitId))
        .filter((row) => filters.kind === undefined || row.kind === filters.kind)
        .filter(
          (row) =>
            filters.includeExpired || row.expiresAt === null || row.expiresAt.getTime() > now,
        )
        .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());

      return Promise.resolve(rows);
    },

    find(id): Promise<AnnotationRow | null> {
      return Promise.resolve(notes.get(id) ?? null);
    },

    create(record: CreateAnnotationRecord): Promise<AnnotationRow> {
      annotationCounter += 1;

      const row: AnnotationRow = {
        id: `dddddddd-${String(annotationCounter).padStart(4, '0')}-4000-8000-000000000001`,
        kind: record.kind,
        label: record.label,
        geometry: JSON.stringify(record.geometry),
        unitId: record.unitId,
        authorId: record.authorId,
        authorName: 'Auteur de démonstration',
        expiresAt: record.expiresAt,
        createdAt: new Date('2026-08-12T10:00:00.000Z'),
      };

      notes.set(row.id, row);

      return Promise.resolve(row);
    },

    update(id, record: UpdateAnnotationRecord): Promise<AnnotationRow | null> {
      const existing = notes.get(id);
      if (existing === undefined) return Promise.resolve(null);

      const updated: AnnotationRow = {
        ...existing,
        ...(record.label === undefined ? {} : { label: record.label }),
        ...(record.geometry === undefined ? {} : { geometry: JSON.stringify(record.geometry) }),
        ...(record.expiresAt === undefined ? {} : { expiresAt: record.expiresAt }),
      };

      notes.set(id, updated);

      return Promise.resolve(updated);
    },

    remove(id): Promise<boolean> {
      return Promise.resolve(notes.delete(id));
    },
  };
}

/** Un compte du jeu en mémoire, tel qu'un test le déclare. */
export type FakeAdminUser = {
  id: string;
  username: string;
  role: UserRow['role'];
  unitId: string;
  fullName?: string;
  isActive?: boolean;
  mustChangePassword?: boolean;
  lockedUntil?: Date | null;
};

export type FakeAdminVehicle = {
  id: string;
  callSign: string;
  type: DirectoryVehicleRow['type'];
  unitId: string;
  maxSpeedKmh?: number;
  isActive?: boolean;
  deviceSerial?: string | null;
};

export type FakeAdminDevice = {
  id: string;
  serial: string;
  keyPrefix: string;
  isRevoked?: boolean;
  assignment?: { vehicleId: string; callSign: string } | null;
};

let directoryCounter = 0;

/**
 * Répertoire d'administration en mémoire.
 *
 * Il reproduit les propriétés dont les routes dépendent, et **uniquement**
 * celles-là : l'unicité qui produit un 409, la remise à zéro du verrou par une
 * réinitialisation de mot de passe, la levée de révocation par une rotation de
 * clé, et le remplacement d'une affectation ouverte par une autre. Le reste —
 * transaction, contraintes réelles, jointures — est éprouvé contre un vrai
 * PostgreSQL par `admin.db.test.ts`.
 */
export function createFakeDirectoryRepository(seeds: {
  units?: UnitRow[];
  users?: FakeAdminUser[];
  vehicles?: FakeAdminVehicle[];
  devices?: FakeAdminDevice[];
}): DirectoryRepository {
  const units = [...(seeds.units ?? [])];

  const users = new Map<string, UserRow>(
    (seeds.users ?? []).map((seed) => [
      seed.id,
      {
        id: seed.id,
        username: seed.username,
        fullName: seed.fullName ?? 'Compte de démonstration',
        role: seed.role,
        unitId: seed.unitId,
        isActive: seed.isActive ?? true,
        mustChangePassword: seed.mustChangePassword ?? false,
        lockedUntil: seed.lockedUntil ?? null,
        lastLoginAt: null,
        createdAt: new Date('2026-08-01T08:00:00.000Z'),
      },
    ]),
  );

  const vehicles = new Map<string, DirectoryVehicleRow>(
    (seeds.vehicles ?? []).map((seed) => [
      seed.id,
      {
        id: seed.id,
        callSign: seed.callSign,
        type: seed.type,
        unitId: seed.unitId,
        maxSpeedKmh: seed.maxSpeedKmh ?? 90,
        isActive: seed.isActive ?? true,
        createdAt: new Date('2026-08-01T08:00:00.000Z'),
        deviceSerial: seed.deviceSerial ?? null,
      },
    ]),
  );

  const devices = new Map<string, DeviceRow>(
    (seeds.devices ?? []).map((seed) => [
      seed.id,
      {
        id: seed.id,
        serial: seed.serial,
        model: null,
        keyPrefix: seed.keyPrefix,
        isRevoked: seed.isRevoked ?? false,
        lastSeenAt: null,
        batteryPct: null,
        createdAt: new Date('2026-08-01T08:00:00.000Z'),
        assignment:
          seed.assignment === undefined || seed.assignment === null
            ? null
            : { ...seed.assignment, startedAt: new Date('2026-08-01T08:00:00.000Z') },
      },
    ]),
  );

  const nextId = (): string => {
    directoryCounter += 1;
    return `eeeeeeee-${String(directoryCounter).padStart(4, '0')}-4000-8000-000000000001`;
  };

  return {
    units(): Promise<UnitRow[]> {
      return Promise.resolve([...units]);
    },

    unitExists(id): Promise<boolean> {
      return Promise.resolve(units.some((unit) => unit.id === id));
    },

    users(): Promise<UserRow[]> {
      return Promise.resolve([...users.values()]);
    },

    findUser(id): Promise<UserRow | null> {
      return Promise.resolve(users.get(id) ?? null);
    },

    createUser(record: CreateUserRecord): Promise<UserRow> {
      if ([...users.values()].some((user) => user.username === record.username)) {
        return Promise.reject(new Duplicate('username'));
      }

      const row: UserRow = {
        id: nextId(),
        username: record.username,
        fullName: record.fullName,
        role: record.role,
        unitId: record.unitId,
        isActive: true,
        mustChangePassword: true,
        lockedUntil: null,
        lastLoginAt: null,
        createdAt: new Date('2026-08-12T10:00:00.000Z'),
      };

      users.set(row.id, row);

      return Promise.resolve(row);
    },

    updateUser(id, record: UpdateUserRecord): Promise<UserRow | null> {
      const existing = users.get(id);
      if (existing === undefined) return Promise.resolve(null);

      const updated: UserRow = {
        ...existing,
        ...(record.fullName === undefined ? {} : { fullName: record.fullName }),
        ...(record.role === undefined ? {} : { role: record.role }),
        ...(record.unitId === undefined ? {} : { unitId: record.unitId }),
        ...(record.isActive === undefined ? {} : { isActive: record.isActive }),
      };

      users.set(id, updated);

      return Promise.resolve(updated);
    },

    resetPassword(id): Promise<UserRow | null> {
      const existing = users.get(id);
      if (existing === undefined) return Promise.resolve(null);

      // Le compte rouvre : c'est la propriété qui compte pour les routes.
      const updated: UserRow = { ...existing, mustChangePassword: true, lockedUntil: null };

      users.set(id, updated);

      return Promise.resolve(updated);
    },

    vehicles(unitIds): Promise<DirectoryVehicleRow[]> {
      const rows = [...vehicles.values()].filter(
        (vehicle) => unitIds === null || unitIds.includes(vehicle.unitId),
      );

      return Promise.resolve(rows);
    },

    createVehicle(record: CreateVehicleRecord): Promise<DirectoryVehicleRow> {
      if ([...vehicles.values()].some((vehicle) => vehicle.callSign === record.callSign)) {
        return Promise.reject(new Duplicate('callSign'));
      }

      const row: DirectoryVehicleRow = {
        id: nextId(),
        callSign: record.callSign,
        type: record.type,
        unitId: record.unitId,
        maxSpeedKmh: record.maxSpeedKmh ?? 90,
        isActive: true,
        createdAt: new Date('2026-08-12T10:00:00.000Z'),
        deviceSerial: null,
      };

      vehicles.set(row.id, row);

      return Promise.resolve(row);
    },

    updateVehicle(id, record: UpdateVehicleRecord): Promise<DirectoryVehicleRow | null> {
      const existing = vehicles.get(id);
      if (existing === undefined) return Promise.resolve(null);

      if (
        record.callSign !== undefined &&
        [...vehicles.values()].some(
          (vehicle) => vehicle.id !== id && vehicle.callSign === record.callSign,
        )
      ) {
        return Promise.reject(new Duplicate('callSign'));
      }

      const updated: DirectoryVehicleRow = {
        ...existing,
        ...(record.callSign === undefined ? {} : { callSign: record.callSign }),
        ...(record.type === undefined ? {} : { type: record.type }),
        ...(record.unitId === undefined ? {} : { unitId: record.unitId }),
        ...(record.maxSpeedKmh === undefined ? {} : { maxSpeedKmh: record.maxSpeedKmh }),
        ...(record.isActive === undefined ? {} : { isActive: record.isActive }),
      };

      vehicles.set(id, updated);

      return Promise.resolve(updated);
    },

    devices(): Promise<DeviceRow[]> {
      return Promise.resolve([...devices.values()]);
    },

    findDevice(id): Promise<DeviceRow | null> {
      return Promise.resolve(devices.get(id) ?? null);
    },

    createDevice(record: CreateDeviceRecord): Promise<DeviceRow> {
      if ([...devices.values()].some((device) => device.serial === record.serial)) {
        return Promise.reject(new Duplicate('serial'));
      }
      if ([...devices.values()].some((device) => device.keyPrefix === record.keyPrefix)) {
        return Promise.reject(new Duplicate('key_prefix'));
      }

      const row: DeviceRow = {
        id: nextId(),
        serial: record.serial,
        model: record.model,
        keyPrefix: record.keyPrefix,
        isRevoked: false,
        lastSeenAt: null,
        batteryPct: null,
        createdAt: new Date('2026-08-12T10:00:00.000Z'),
        assignment: null,
      };

      devices.set(row.id, row);

      return Promise.resolve(row);
    },

    rotateKey(id, _keyHash, keyPrefix): Promise<DeviceRow | null> {
      const existing = devices.get(id);
      if (existing === undefined) return Promise.resolve(null);

      if (
        [...devices.values()].some((device) => device.id !== id && device.keyPrefix === keyPrefix)
      ) {
        return Promise.reject(new Duplicate('key_prefix'));
      }

      // La rotation relève la révocation : c'est ce que les routes annoncent.
      const updated: DeviceRow = { ...existing, keyPrefix, isRevoked: false };
      devices.set(id, updated);

      return Promise.resolve(updated);
    },

    revokeDevice(id): Promise<DeviceRow | null> {
      const existing = devices.get(id);
      if (existing === undefined) return Promise.resolve(null);

      // L'affectation survit à la révocation : le terminal reste rattaché.
      const updated: DeviceRow = { ...existing, isRevoked: true };
      devices.set(id, updated);

      return Promise.resolve(updated);
    },

    assignDevice(deviceId, vehicleId, at): Promise<DeviceRow | null> {
      const existing = devices.get(deviceId);
      if (existing === undefined) return Promise.resolve(null);

      const vehicle = vehicleId === null ? null : vehicles.get(vehicleId);

      const updated: DeviceRow = {
        ...existing,
        assignment:
          vehicleId === null || vehicle === undefined || vehicle === null
            ? null
            : { vehicleId, callSign: vehicle.callSign, startedAt: at },
      };

      devices.set(deviceId, updated);

      return Promise.resolve(updated);
    },
  };
}
