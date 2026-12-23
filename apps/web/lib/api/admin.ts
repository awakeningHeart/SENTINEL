import {
  adminDeviceViewSchema,
  adminUserViewSchema,
  adminVehicleViewSchema,
  auditPageSchema,
  devicesResponseSchema,
  issuedCredentialsSchema,
  issuedDeviceKeySchema,
  unitsResponseSchema,
  usersResponseSchema,
  vehiclesResponseSchema,
} from '@sentinel/shared';
import type {
  AdminDeviceView,
  AdminUserView,
  AdminVehicleView,
  AuditAction,
  AuditPage,
  CreateDeviceInput,
  CreateUserInput,
  CreateVehicleInput,
  IssuedCredentials,
  IssuedDeviceKey,
  UnitView,
  UpdateUserInput,
  UpdateVehicleInput,
} from '@sentinel/shared';

import type { ApiClient } from './client';

/**
 * Clés du cache de requêtes (TASKS.md 7.13).
 *
 * Les quatre répertoires sont séparés : une écriture sur un compte n'a aucune
 * raison de faire recharger la liste des terminaux, et le journal d'audit —
 * qui grossit tout seul — n'a rien à voir avec les trois autres.
 */
export const adminKeys = {
  all: ['admin'] as const,
  units: () => [...adminKeys.all, 'unites'] as const,
  users: () => [...adminKeys.all, 'comptes'] as const,
  vehicles: () => [...adminKeys.all, 'vehicules'] as const,
  devices: () => [...adminKeys.all, 'terminaux'] as const,
  audit: (filters: AuditFilters) => [...adminKeys.all, 'audit', filters] as const,
};

/**
 * L'organigramme.
 *
 * Lisible par tout rôle qui lit la carte : c'est ce qui manquait à l'interface
 * depuis la tâche 7.3 — un `unitId` sans nom d'unité est une énigme.
 */
export function fetchUnits(client: ApiClient, signal?: AbortSignal): Promise<readonly UnitView[]> {
  return client
    .request('/units', { schema: unitsResponseSchema, ...(signal ? { signal } : {}) })
    .then((response) => response.units);
}

/**
 * Le répertoire des véhicules, filtré par la portée du jeton.
 *
 * Distinct de l'instantané de flotte : celui-ci porte les positions et demande
 * `read position`, que l'`ANALYSTE` n'a pas. Ici, un indicatif et un
 * identifiant suffisent — c'est ce dont l'écran d'historique a besoin pour lui
 * proposer un choix.
 */
export function fetchVehicles(
  client: ApiClient,
  signal?: AbortSignal,
): Promise<readonly AdminVehicleView[]> {
  return client
    .request('/vehicles', { schema: vehiclesResponseSchema, ...(signal ? { signal } : {}) })
    .then((response) => response.vehicles);
}

export function fetchUsers(
  client: ApiClient,
  signal?: AbortSignal,
): Promise<readonly AdminUserView[]> {
  return client
    .request('/admin/users', { schema: usersResponseSchema, ...(signal ? { signal } : {}) })
    .then((response) => response.users);
}

/**
 * Crée un compte et rend son mot de passe provisoire.
 *
 * Le secret **n'est rendu qu'ici**. Il n'existe aucune route pour le relire :
 * l'écran doit le montrer à l'administrateur au moment où il arrive, puis
 * l'oublier avec le reste de la réponse (SECURITY.md §1).
 */
export function createUser(client: ApiClient, input: CreateUserInput): Promise<IssuedCredentials> {
  return client.request('/admin/users', {
    method: 'POST',
    body: input,
    schema: issuedCredentialsSchema,
  });
}

export function updateUser(
  client: ApiClient,
  id: string,
  input: UpdateUserInput,
): Promise<AdminUserView> {
  return client.request(`/admin/users/${id}`, {
    method: 'PATCH',
    body: input,
    schema: adminUserViewSchema,
  });
}

/** Réinitialise un mot de passe : nouveau secret provisoire, verrou levé. */
export function resetPassword(client: ApiClient, id: string): Promise<IssuedCredentials> {
  return client.request(`/admin/users/${id}/password`, {
    method: 'POST',
    schema: issuedCredentialsSchema,
  });
}

export function createVehicle(
  client: ApiClient,
  input: CreateVehicleInput,
): Promise<AdminVehicleView> {
  return client.request('/admin/vehicles', {
    method: 'POST',
    body: input,
    schema: adminVehicleViewSchema,
  });
}

export function updateVehicle(
  client: ApiClient,
  id: string,
  input: UpdateVehicleInput,
): Promise<AdminVehicleView> {
  return client.request(`/admin/vehicles/${id}`, {
    method: 'PATCH',
    body: input,
    schema: adminVehicleViewSchema,
  });
}

export function fetchDevices(
  client: ApiClient,
  signal?: AbortSignal,
): Promise<readonly AdminDeviceView[]> {
  return client
    .request('/admin/devices', { schema: devicesResponseSchema, ...(signal ? { signal } : {}) })
    .then((response) => response.devices);
}

/** Crée un terminal et rend sa clé, une seule fois (SECURITY.md §2). */
export function createDevice(
  client: ApiClient,
  input: CreateDeviceInput,
): Promise<IssuedDeviceKey> {
  return client.request('/admin/devices', {
    method: 'POST',
    body: input,
    schema: issuedDeviceKeySchema,
  });
}

/** Fait tourner la clé d'un terminal — et relève sa révocation, s'il en portait une. */
export function rotateDeviceKey(client: ApiClient, id: string): Promise<IssuedDeviceKey> {
  return client.request(`/admin/devices/${id}/rotate-key`, {
    method: 'POST',
    schema: issuedDeviceKeySchema,
  });
}

export function revokeDevice(client: ApiClient, id: string): Promise<AdminDeviceView> {
  return client.request(`/admin/devices/${id}/revoke`, {
    method: 'POST',
    schema: adminDeviceViewSchema,
  });
}

/** Affecte un terminal à un véhicule, ou l'en retire quand `vehicleId` est nul. */
export function assignDevice(
  client: ApiClient,
  id: string,
  vehicleId: string | null,
): Promise<AdminDeviceView> {
  return client.request(`/admin/devices/${id}/assignment`, {
    method: 'POST',
    body: { vehicleId },
    schema: adminDeviceViewSchema,
  });
}

/** Filtres du journal d'audit. Ils entrent dans la clé de cache. */
export type AuditFilters = {
  readonly action: AuditAction | null;
  readonly actorId: string | null;
};

export const NO_AUDIT_FILTERS: AuditFilters = { action: null, actorId: null };

/** Nombre de lignes par page de journal. */
export const AUDIT_PAGE_SIZE = 50;

/**
 * Une page du journal d'audit.
 *
 * `before` est le curseur rendu par la page précédente : le journal grossit
 * pendant qu'on le lit, et une pagination par décalage ferait sauter ou répéter
 * des lignes — sur un journal d'audit, l'un comme l'autre est inacceptable.
 */
export function fetchAudit(
  client: ApiClient,
  filters: AuditFilters,
  before: string | null,
  signal?: AbortSignal,
): Promise<AuditPage> {
  return client.request('/admin/audit', {
    schema: auditPageSchema,
    query: {
      ...(filters.action === null ? {} : { action: filters.action }),
      ...(filters.actorId === null ? {} : { actorId: filters.actorId }),
      ...(before === null ? {} : { before }),
      limit: AUDIT_PAGE_SIZE,
    },
    ...(signal ? { signal } : {}),
  });
}
