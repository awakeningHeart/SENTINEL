// Administration : frontières de `/admin/units`, `/admin/users`,
// `/admin/vehicles` et `/admin/devices` (PRD.md §2 F7, TASKS.md 7.13).
//
// Ces routes n'existaient pas : la note de la tâche 3.9 les a explicitement
// renvoyées ici — « l'administration des comptes et des terminaux relève de la
// tâche 7.13, qui aura besoin de son propre module ». Elles sont donc écrites
// avec l'écran qui les consomme.
//
// **Trois secrets ne traversent cette frontière qu'une fois** : le mot de passe
// provisoire d'un compte créé, celui d'un compte réinitialisé, et la clé d'un
// terminal (à sa création comme à sa rotation). Ils ne sont jamais relisibles —
// la base n'en garde qu'un hachage —, ce qui est la seule façon de tenir la
// promesse de SECURITY.md §2 : un secret que le serveur peut relire est un
// secret que le serveur peut perdre.

import { z } from 'zod';

import { ROLES } from './permissions';
import type { Role } from './permissions';
import { VEHICLE_TYPES } from './fleet';
import type { VehicleType } from './fleet';

/* -------------------------------------------------------------------------
 * Unités
 * ---------------------------------------------------------------------- */

/**
 * Une unité de l'organigramme.
 *
 * Cette lecture manquait à toute l'interface : sans elle, un `unitId` est un
 * UUID, et l'écart est consigné depuis la tâche 7.3 — « une liste d'UUID ne
 * serait pas un filtre, ce serait une énigme ». L'administration ne peut pas
 * s'en passer non plus : on ne crée pas un compte sans choisir son unité.
 */
export type UnitView = {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly parentId: string | null;
};

export const unitViewSchema: z.ZodType<UnitView> = z.object({
  id: z.uuid(),
  code: z.string().min(1),
  name: z.string().min(1),
  parentId: z.uuid().nullable(),
});

export type UnitsResponse = { readonly units: readonly UnitView[] };

export const unitsResponseSchema: z.ZodType<UnitsResponse> = z.object({
  units: z.array(unitViewSchema),
});

/* -------------------------------------------------------------------------
 * Utilisateurs
 * ---------------------------------------------------------------------- */

/**
 * Rôles qu'un administrateur peut attribuer.
 *
 * `TERMINAL` en est exclu : un terminal ne se connecte pas avec un mot de passe
 * mais avec une clé (SECURITY.md §2), et le module d'authentification refuse
 * déjà d'ouvrir une session à ce rôle. Créer un tel compte produirait une ligne
 * que rien ne peut employer — et un administrateur qui la crée croit avoir fait
 * quelque chose.
 */
export const MANAGEABLE_ROLES = ROLES.filter((role): role is Role => role !== 'TERMINAL');

/**
 * Identifiant de connexion.
 *
 * Minuscules, chiffres, point, tiret et souligné. Il apparaît dans les journaux,
 * dans les URL d'administration et dans le journal d'audit : y admettre des
 * espaces ou des accents rendrait ces trois-là ambigus, et deux comptes
 * distinguables uniquement par une majuscule seraient une invitation à
 * l'erreur.
 */
const username = z
  .string()
  .trim()
  .min(3)
  .max(64)
  .regex(/^[a-z0-9._-]+$/, 'minuscules, chiffres, « . », « - » et « _ » seulement');

const fullName = z.string().trim().min(1).max(120);

export const createUserSchema = z
  .object({
    username,
    fullName,
    role: z.enum(MANAGEABLE_ROLES),
    unitId: z.uuid(),
  })
  .strict();

export type CreateUserInput = z.infer<typeof createUserSchema>;

/**
 * Modification d'un compte.
 *
 * Ni le mot de passe ni l'identifiant de connexion n'y figurent. Le premier a sa
 * route, parce qu'il produit un secret à remettre en main propre ; le second est
 * **immuable** — il est recopié dans le journal d'audit à chaque ligne, et le
 * changer ferait mentir tout l'historique de ce compte.
 */
export const updateUserSchema = z
  .object({
    fullName: fullName.optional(),
    role: z.enum(MANAGEABLE_ROLES).optional(),
    unitId: z.uuid().optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, 'aucune modification demandée');

export type UpdateUserInput = z.infer<typeof updateUserSchema>;

/** Un compte, tel que l'administration le lit. Jamais de hachage, jamais de secret. */
export type AdminUserView = {
  readonly id: string;
  readonly username: string;
  readonly fullName: string;
  readonly role: Role;
  readonly unitId: string;
  readonly isActive: boolean;
  readonly mustChangePassword: boolean;
  /** Instant jusqu'auquel le compte refuse toute connexion, ou `null`. */
  readonly lockedUntil: string | null;
  readonly lastLoginAt: string | null;
  readonly createdAt: string;
};

export const adminUserViewSchema: z.ZodType<AdminUserView> = z.object({
  id: z.uuid(),
  username: z.string().min(1),
  fullName: z.string().min(1),
  role: z.enum(ROLES),
  unitId: z.uuid(),
  isActive: z.boolean(),
  mustChangePassword: z.boolean(),
  lockedUntil: z.iso.datetime().nullable(),
  lastLoginAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
});

export type UsersResponse = { readonly users: readonly AdminUserView[] };

export const usersResponseSchema: z.ZodType<UsersResponse> = z.object({
  users: z.array(adminUserViewSchema),
});

/**
 * Réponse d'une création de compte ou d'une réinitialisation.
 *
 * Le mot de passe **n'est rendu qu'ici**, une seule fois. La base n'en garde
 * qu'un hachage argon2id : il n'existe aucune route pour le relire, et c'est
 * volontaire. L'interface doit donc le présenter en clair à l'administrateur au
 * moment où il apparaît — puis l'oublier avec le reste de la réponse.
 */
export type IssuedCredentials = {
  readonly user: AdminUserView;
  readonly temporaryPassword: string;
};

export const issuedCredentialsSchema: z.ZodType<IssuedCredentials> = z.object({
  user: adminUserViewSchema,
  temporaryPassword: z.string().min(1),
});

/* -------------------------------------------------------------------------
 * Véhicules
 * ---------------------------------------------------------------------- */

const callSign = z
  .string()
  .trim()
  .min(2)
  .max(32)
  .regex(/^[A-Z0-9-]+$/, 'majuscules, chiffres et tirets seulement');

/**
 * Seuil de vitesse d'un véhicule.
 *
 * C'est le paramètre de la règle `EXCES_VITESSE` (PRD.md §2 F5) : ce n'est pas
 * une décoration de fiche. Les bornes écartent les valeurs qui rendraient la
 * règle muette (un seuil à 500 km/h) ou hurlante (un seuil à 5).
 */
const maxSpeedKmh = z.number().int().min(30).max(200);

export const createVehicleSchema = z
  .object({
    callSign,
    type: z.enum(VEHICLE_TYPES),
    unitId: z.uuid(),
    maxSpeedKmh: maxSpeedKmh.optional(),
  })
  .strict();

export type CreateVehicleInput = z.infer<typeof createVehicleSchema>;

export const updateVehicleSchema = z
  .object({
    callSign: callSign.optional(),
    type: z.enum(VEHICLE_TYPES).optional(),
    unitId: z.uuid().optional(),
    maxSpeedKmh: maxSpeedKmh.optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, 'aucune modification demandée');

export type UpdateVehicleInput = z.infer<typeof updateVehicleSchema>;

export type AdminVehicleView = {
  readonly id: string;
  readonly callSign: string;
  readonly type: VehicleType;
  readonly unitId: string;
  readonly maxSpeedKmh: number;
  readonly isActive: boolean;
  readonly createdAt: string;
  /** Terminal actuellement affecté, s'il y en a un. */
  readonly deviceSerial: string | null;
};

export const adminVehicleViewSchema: z.ZodType<AdminVehicleView> = z.object({
  id: z.uuid(),
  callSign: z.string().min(1),
  type: z.enum(VEHICLE_TYPES),
  unitId: z.uuid(),
  maxSpeedKmh: z.number().int(),
  isActive: z.boolean(),
  createdAt: z.iso.datetime(),
  deviceSerial: z.string().nullable(),
});

export type VehiclesResponse = { readonly vehicles: readonly AdminVehicleView[] };

export const vehiclesResponseSchema: z.ZodType<VehiclesResponse> = z.object({
  vehicles: z.array(adminVehicleViewSchema),
});

/* -------------------------------------------------------------------------
 * Terminaux
 * ---------------------------------------------------------------------- */

const serial = z
  .string()
  .trim()
  .min(3)
  .max(64)
  .regex(/^[A-Za-z0-9-]+$/, 'lettres, chiffres et tirets seulement');

export const createDeviceSchema = z
  .object({ serial, model: z.string().trim().max(64).optional() })
  .strict();

export type CreateDeviceInput = z.infer<typeof createDeviceSchema>;

/**
 * Affectation d'un terminal à un véhicule.
 *
 * `null` **désaffecte** : c'est la même opération vue de l'autre côté, et deux
 * routes séparées auraient laissé exister l'état « affecté à personne mais pas
 * désaffecté ». L'historique, lui, garde les deux périodes (PRD.md §2 F7).
 */
export const assignDeviceSchema = z.object({ vehicleId: z.uuid().nullable() }).strict();

export type AssignDeviceInput = z.infer<typeof assignDeviceSchema>;

/** L'affectation en cours d'un terminal. */
export type DeviceAssignmentView = {
  readonly vehicleId: string;
  readonly callSign: string;
  readonly startedAt: string;
};

export type AdminDeviceView = {
  readonly id: string;
  readonly serial: string;
  readonly model: string | null;
  /**
   * Huit caractères en clair : ce que l'ingestion lit pour retrouver le
   * terminal avant de vérifier le hachage. Ce n'est **pas** la clé, et
   * l'afficher ne compromet rien — c'est ce qui permet de reconnaître un
   * terminal dans un journal sans jamais y écrire son secret.
   */
  readonly keyPrefix: string;
  readonly isRevoked: boolean;
  readonly lastSeenAt: string | null;
  readonly batteryPct: number | null;
  readonly createdAt: string;
  readonly assignment: DeviceAssignmentView | null;
};

export const adminDeviceViewSchema: z.ZodType<AdminDeviceView> = z.object({
  id: z.uuid(),
  serial: z.string().min(1),
  model: z.string().nullable(),
  keyPrefix: z.string().min(1),
  isRevoked: z.boolean(),
  lastSeenAt: z.iso.datetime().nullable(),
  batteryPct: z.number().nullable(),
  createdAt: z.iso.datetime(),
  assignment: z
    .object({
      vehicleId: z.uuid(),
      callSign: z.string().min(1),
      startedAt: z.iso.datetime(),
    })
    .nullable(),
});

export type DevicesResponse = { readonly devices: readonly AdminDeviceView[] };

export const devicesResponseSchema: z.ZodType<DevicesResponse> = z.object({
  devices: z.array(adminDeviceViewSchema),
});

/**
 * Réponse d'une création de terminal ou d'une rotation de clé.
 *
 * Même règle que pour un mot de passe : la clé n'apparaît qu'ici, une seule
 * fois. Elle doit être recopiée dans le terminal à cet instant ; personne — pas
 * même un administrateur — ne pourra la relire ensuite (SECURITY.md §2).
 */
export type IssuedDeviceKey = {
  readonly device: AdminDeviceView;
  readonly key: string;
};

export const issuedDeviceKeySchema: z.ZodType<IssuedDeviceKey> = z.object({
  device: adminDeviceViewSchema,
  key: z.string().min(1),
});
