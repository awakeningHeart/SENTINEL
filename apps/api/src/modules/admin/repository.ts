// Répertoire d'administration : unités, comptes, véhicules, terminaux
// (PRD.md §2 F7, TASKS.md 7.13).
//
// **Prisma et non SQL brut**, contrairement aux zones, aux positions et aux
// annotations : aucune de ces tables ne porte de colonne PostGIS, et le client
// généré sait tout ce dont ce module a besoin — y compris les jointures et la
// transaction de réaffectation. Écrire du SQL ici n'aurait acheté aucune
// capacité et perdu le typage.
//
// Le module ne connaît **aucun secret en clair**. Les mots de passe et les clés
// de terminal lui arrivent déjà hachés : c'est le routeur qui les engendre et
// qui les rend une fois à l'appelant. Un dépôt qui hacherait lui-même finirait
// par exposer une fonction « rendre la clé », qui est exactement ce qui ne doit
// pas exister (SECURITY.md §2).

import { Prisma, getDb } from '@sentinel/db';
import type { Role, VehicleType } from '@sentinel/shared';

export type UnitRow = {
  id: string;
  code: string;
  name: string;
  parentId: string | null;
};

export type UserRow = {
  id: string;
  username: string;
  fullName: string;
  role: Role;
  unitId: string;
  isActive: boolean;
  mustChangePassword: boolean;
  lockedUntil: Date | null;
  lastLoginAt: Date | null;
  createdAt: Date;
};

export type VehicleRow = {
  id: string;
  callSign: string;
  type: VehicleType;
  unitId: string;
  maxSpeedKmh: number;
  isActive: boolean;
  createdAt: Date;
  /** Terminal actuellement affecté, ou `null`. */
  deviceSerial: string | null;
};

export type DeviceRow = {
  id: string;
  serial: string;
  model: string | null;
  keyPrefix: string;
  isRevoked: boolean;
  lastSeenAt: Date | null;
  batteryPct: number | null;
  createdAt: Date;
  assignment: { vehicleId: string; callSign: string; startedAt: Date } | null;
};

export type CreateUserRecord = {
  username: string;
  fullName: string;
  role: Role;
  unitId: string;
  passwordHash: string;
};

export type UpdateUserRecord = {
  fullName?: string | undefined;
  role?: Role | undefined;
  unitId?: string | undefined;
  isActive?: boolean | undefined;
};

export type CreateVehicleRecord = {
  callSign: string;
  type: VehicleType;
  unitId: string;
  maxSpeedKmh?: number | undefined;
};

export type UpdateVehicleRecord = {
  callSign?: string | undefined;
  type?: VehicleType | undefined;
  unitId?: string | undefined;
  maxSpeedKmh?: number | undefined;
  isActive?: boolean | undefined;
};

export type CreateDeviceRecord = {
  serial: string;
  model: string | null;
  keyHash: string;
  keyPrefix: string;
};

/**
 * Une valeur déjà prise : identifiant de connexion, indicatif, numéro de série,
 * préfixe de clé.
 *
 * Distinguée d'une panne parce que la conduite l'est aussi : l'appelant en tire
 * un 409 et **nomme le champ**, là où une erreur Prisma brute donnerait un 500
 * et un journal à déchiffrer.
 */
export class Duplicate extends Error {
  constructor(readonly field: string) {
    super(`valeur déjà utilisée : ${field}`);
    this.name = 'Duplicate';
  }
}

/** Vrai pour la violation d'unicité de PostgreSQL, telle que Prisma la remonte. */
function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/** Champ visé par la violation, tel que Prisma le nomme dans sa cible. */
function violatedField(error: unknown, fallback: string): string {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return fallback;

  const target: unknown = error.meta?.['target'];
  if (Array.isArray(target) && typeof target[0] === 'string') return target[0];

  return fallback;
}

export type DirectoryRepository = {
  units(): Promise<UnitRow[]>;
  unitExists(id: string): Promise<boolean>;

  users(): Promise<UserRow[]>;
  findUser(id: string): Promise<UserRow | null>;
  createUser(record: CreateUserRecord): Promise<UserRow>;
  updateUser(id: string, record: UpdateUserRecord): Promise<UserRow | null>;
  /** Remplace le mot de passe, impose son changement et rouvre le compte. */
  resetPassword(id: string, passwordHash: string): Promise<UserRow | null>;

  /** Véhicules des unités données, ou tous si la portée est totale. */
  vehicles(unitIds: readonly string[] | null): Promise<VehicleRow[]>;
  createVehicle(record: CreateVehicleRecord): Promise<VehicleRow>;
  updateVehicle(id: string, record: UpdateVehicleRecord): Promise<VehicleRow | null>;

  devices(): Promise<DeviceRow[]>;
  findDevice(id: string): Promise<DeviceRow | null>;
  createDevice(record: CreateDeviceRecord): Promise<DeviceRow>;
  rotateKey(id: string, keyHash: string, keyPrefix: string): Promise<DeviceRow | null>;
  revokeDevice(id: string): Promise<DeviceRow | null>;
  /** Ferme l'affectation en cours et en ouvre une nouvelle, ou ne fait que fermer. */
  assignDevice(deviceId: string, vehicleId: string | null, at: Date): Promise<DeviceRow | null>;
};

const USER_FIELDS = {
  id: true,
  username: true,
  fullName: true,
  role: true,
  unitId: true,
  isActive: true,
  mustChangePassword: true,
  lockedUntil: true,
  lastLoginAt: true,
  createdAt: true,
} as const;

export function createDirectoryRepository(): DirectoryRepository {
  const db = getDb();

  /**
   * Affectation en cours d'un terminal, avec l'indicatif du véhicule.
   *
   * `endedAt: null` désigne l'affectation ouverte ; l'invariant « au plus une
   * par terminal » est tenu par ce module (voir `assignDevice`) et non par une
   * contrainte, que Prisma ne sait pas décrire — c'est l'arbitrage consigné dans
   * `schema.prisma`. La lecture prend donc la plus récente, ce qui rend la vue
   * juste même si l'invariant venait à être enfreint.
   */
  const openAssignment = {
    where: { endedAt: null },
    orderBy: { startedAt: 'desc' },
    take: 1,
    select: { vehicleId: true, startedAt: true, vehicle: { select: { callSign: true } } },
  } as const;

  type DeviceRecord = {
    id: string;
    serial: string;
    model: string | null;
    keyPrefix: string;
    isRevoked: boolean;
    lastSeenAt: Date | null;
    batteryPct: number | null;
    createdAt: Date;
    assignments: { vehicleId: string; startedAt: Date; vehicle: { callSign: string } }[];
  };

  const toDevice = (record: DeviceRecord): DeviceRow => {
    const current = record.assignments[0];

    return {
      id: record.id,
      serial: record.serial,
      model: record.model,
      keyPrefix: record.keyPrefix,
      isRevoked: record.isRevoked,
      lastSeenAt: record.lastSeenAt,
      batteryPct: record.batteryPct,
      createdAt: record.createdAt,
      assignment:
        current === undefined
          ? null
          : {
              vehicleId: current.vehicleId,
              callSign: current.vehicle.callSign,
              startedAt: current.startedAt,
            },
    };
  };

  type VehicleRecord = {
    id: string;
    callSign: string;
    type: VehicleType;
    unitId: string;
    maxSpeedKmh: number;
    isActive: boolean;
    createdAt: Date;
    assignments: { device: { serial: string } }[];
  };

  const toVehicle = (record: VehicleRecord): VehicleRow => ({
    id: record.id,
    callSign: record.callSign,
    type: record.type,
    unitId: record.unitId,
    maxSpeedKmh: record.maxSpeedKmh,
    isActive: record.isActive,
    createdAt: record.createdAt,
    deviceSerial: record.assignments[0]?.device.serial ?? null,
  });

  const vehicleSelect = {
    id: true,
    callSign: true,
    type: true,
    unitId: true,
    maxSpeedKmh: true,
    isActive: true,
    createdAt: true,
    assignments: {
      where: { endedAt: null },
      orderBy: { startedAt: 'desc' },
      take: 1,
      select: { device: { select: { serial: true } } },
    },
  } as const;

  const deviceSelect = {
    id: true,
    serial: true,
    model: true,
    keyPrefix: true,
    isRevoked: true,
    lastSeenAt: true,
    batteryPct: true,
    createdAt: true,
    assignments: openAssignment,
  } as const;

  async function deviceById(id: string): Promise<DeviceRow | null> {
    const record = await db.device.findUnique({ where: { id }, select: deviceSelect });

    return record === null ? null : toDevice(record);
  }

  return {
    units(): Promise<UnitRow[]> {
      return db.unit.findMany({
        select: { id: true, code: true, name: true, parentId: true },
        orderBy: { code: 'asc' },
      });
    },

    async unitExists(id): Promise<boolean> {
      return (await db.unit.count({ where: { id } })) > 0;
    },

    users(): Promise<UserRow[]> {
      return db.user.findMany({ select: USER_FIELDS, orderBy: { username: 'asc' } });
    },

    findUser(id): Promise<UserRow | null> {
      return db.user.findUnique({ where: { id }, select: USER_FIELDS });
    },

    async createUser(record): Promise<UserRow> {
      try {
        return await db.user.create({ data: record, select: USER_FIELDS });
      } catch (error) {
        if (isUniqueViolation(error)) throw new Duplicate(violatedField(error, 'username'));
        throw error;
      }
    },

    async updateUser(id, record): Promise<UserRow | null> {
      try {
        return await db.user.update({ where: { id }, data: record, select: USER_FIELDS });
      } catch (error) {
        // `P2025` : la ligne a disparu entre la lecture et l'écriture.
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
          return null;
        }
        throw error;
      }
    },

    async resetPassword(id, passwordHash): Promise<UserRow | null> {
      try {
        return await db.user.update({
          where: { id },
          data: {
            passwordHash,
            // Le compte rouvre : réinitialiser un mot de passe est aussi ce
            // qu'on fait pour débloquer un compte verrouillé par cinq échecs
            // (SECURITY.md §1). Laisser le verrou en place obligerait à
            // attendre quinze minutes après avoir remis un secret en main
            // propre.
            mustChangePassword: true,
            failedLoginCount: 0,
            lockedUntil: null,
          },
          select: USER_FIELDS,
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
          return null;
        }
        throw error;
      }
    },

    async vehicles(unitIds): Promise<VehicleRow[]> {
      const records = await db.vehicle.findMany({
        ...(unitIds === null ? {} : { where: { unitId: { in: [...unitIds] } } }),
        select: vehicleSelect,
        orderBy: { callSign: 'asc' },
      });

      return records.map(toVehicle);
    },

    async createVehicle(record): Promise<VehicleRow> {
      try {
        const created = await db.vehicle.create({
          data: {
            callSign: record.callSign,
            type: record.type,
            unitId: record.unitId,
            ...(record.maxSpeedKmh === undefined ? {} : { maxSpeedKmh: record.maxSpeedKmh }),
          },
          select: vehicleSelect,
        });

        return toVehicle(created);
      } catch (error) {
        if (isUniqueViolation(error)) throw new Duplicate(violatedField(error, 'callSign'));
        throw error;
      }
    },

    async updateVehicle(id, record): Promise<VehicleRow | null> {
      try {
        const updated = await db.vehicle.update({
          where: { id },
          data: record,
          select: vehicleSelect,
        });

        return toVehicle(updated);
      } catch (error) {
        if (isUniqueViolation(error)) throw new Duplicate(violatedField(error, 'callSign'));
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
          return null;
        }
        throw error;
      }
    },

    async devices(): Promise<DeviceRow[]> {
      const records = await db.device.findMany({
        select: deviceSelect,
        orderBy: { serial: 'asc' },
      });

      return records.map(toDevice);
    },

    findDevice(id): Promise<DeviceRow | null> {
      return deviceById(id);
    },

    async createDevice(record): Promise<DeviceRow> {
      try {
        const created = await db.device.create({ data: record, select: deviceSelect });

        return toDevice(created);
      } catch (error) {
        if (isUniqueViolation(error)) throw new Duplicate(violatedField(error, 'serial'));
        throw error;
      }
    },

    async rotateKey(id, keyHash, keyPrefix): Promise<DeviceRow | null> {
      try {
        const updated = await db.device.update({
          where: { id },
          // La rotation **relève** la révocation : c'est le geste par lequel on
          // remet en service un terminal retrouvé, avec un secret neuf. Le
          // maintenir révoqué obligerait à créer un second terminal pour le même
          // matériel, et l'historique d'affectation s'en trouverait coupé.
          data: { keyHash, keyPrefix, isRevoked: false },
          select: deviceSelect,
        });

        return toDevice(updated);
      } catch (error) {
        // Collision de préfixe : huit caractères, donc rare mais possible.
        // L'appelant rejoue avec une autre clé (`schema.prisma`).
        if (isUniqueViolation(error)) throw new Duplicate(violatedField(error, 'keyPrefix'));
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
          return null;
        }
        throw error;
      }
    },

    async revokeDevice(id): Promise<DeviceRow | null> {
      try {
        const updated = await db.device.update({
          where: { id },
          data: { isRevoked: true },
          select: deviceSelect,
        });

        return toDevice(updated);
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
          return null;
        }
        throw error;
      }
    },

    async assignDevice(deviceId, vehicleId, at): Promise<DeviceRow | null> {
      const device = await db.device.count({ where: { id: deviceId } });
      if (device === 0) return null;

      /*
       * Fermer puis ouvrir, **dans une transaction**.
       *
       * L'invariant « au plus une affectation ouverte par terminal » n'est pas
       * porté par une contrainte : Prisma ne sait pas décrire une unicité
       * partielle (`schema.prisma`). Sans transaction, deux réaffectations
       * simultanées laisseraient deux affectations ouvertes — et l'ingestion
       * attribuerait les positions au mauvais véhicule.
       */
      await db.$transaction([
        db.deviceAssignment.updateMany({
          where: { deviceId, endedAt: null },
          data: { endedAt: at },
        }),
        ...(vehicleId === null
          ? []
          : [db.deviceAssignment.create({ data: { deviceId, vehicleId, startedAt: at } })]),
      ]);

      return deviceById(deviceId);
    },
  };
}
