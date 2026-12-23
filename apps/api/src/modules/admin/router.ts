// Administration : unités, comptes, véhicules, terminaux (PRD.md §2 F7,
// TASKS.md 7.13).
//
// Ces routes manquaient. La note de la tâche 3.9 les avait explicitement
// renvoyées ici — « l'administration des comptes et des terminaux relève de la
// tâche 7.13, qui aura besoin de son propre module » — et l'écran ne pouvait pas
// être écrit sans elles.
//
// **Deux routes sont montées hors de `/admin`**, et ce n'est pas une
// inconséquence : `GET /units` et `GET /vehicles` sont des **lectures de
// répertoire**, pas des actes d'administration. ARCHITECTURE.md §4 prévoit la
// seconde ; la première lui manque, alors que toute l'interface en dépend — un
// `unitId` sans nom d'unité est une énigme, écart consigné depuis la tâche 7.3.
// Les y ranger sous `/admin` aurait laissé croire qu'il faut être administrateur
// pour lire le nom de sa propre unité.
//
// **Trois secrets ne sortent qu'une fois** : le mot de passe d'un compte créé,
// celui d'un compte réinitialisé, la clé d'un terminal. Ils sont engendrés ici,
// hachés avant d'atteindre le dépôt, et rendus dans la réponse — jamais
// relisibles ensuite, jamais journalisés.

import type {
  AdminDeviceView,
  AdminUserView,
  AdminVehicleView,
  AssignDeviceInput,
  CreateDeviceInput,
  CreateUserInput,
  CreateVehicleInput,
  UnitView,
  UpdateUserInput,
  UpdateVehicleInput,
} from '@sentinel/shared';
import {
  assignDeviceSchema,
  createDeviceSchema,
  createUserSchema,
  createVehicleSchema,
  updateUserSchema,
  updateVehicleSchema,
} from '@sentinel/shared';
import { generateDeviceKey, generateTemporaryPassword, hashSecret } from '@sentinel/shared/crypto';
import { Router } from 'express';
import type { RequestHandler } from 'express';
import { z } from 'zod';

import { jsonBody } from '../../http/body';
import { HttpError, handle, notFound } from '../../http/errors';
import { parseBody, parseParams, parseQuery } from '../../http/validate';
import { createAudited } from '../../middleware/audit';
import { sessionOf } from '../../middleware/authenticate';
import { requirePermission } from '../../middleware/require-permission';
import type { AuditWriter } from '../audit/writer';
import { Duplicate } from './repository';
import type { DeviceRow, DirectoryRepository, UserRow, VehicleRow } from './repository';

const idParams = z.object({ id: z.uuid() }).strict();

/**
 * Aucune de ces listes ne prend de paramètre.
 *
 * Un schéma vide et `.strict()` plutôt que rien : une faute de frappe sur un
 * filtre imaginaire — `?unit=…` — serait sinon ignorée en silence, et
 * l'appelant conclurait que le filtre ne trouve personne plutôt qu'il n'existe
 * pas. C'est la règle que suivent déjà les autres listes du serveur.
 */
const noQuery = z.object({}).strict();

/**
 * Nombre de tentatives sur une collision de préfixe de clé.
 *
 * Huit caractères `base64url` : la collision est rare mais possible, et
 * `schema.prisma` prévoit qu'une rotation qui collisionne « échoue et est
 * rejouée ». Trois essais rendent l'échec réel impossible en pratique tout en
 * gardant une borne — une boucle sans fin sur une base en panne d'unicité
 * bloquerait la requête au lieu de la faire échouer.
 */
const KEY_ATTEMPTS = 3;

function toUser(row: UserRow): AdminUserView {
  return {
    id: row.id,
    username: row.username,
    fullName: row.fullName,
    role: row.role,
    unitId: row.unitId,
    isActive: row.isActive,
    mustChangePassword: row.mustChangePassword,
    lockedUntil: row.lockedUntil?.toISOString() ?? null,
    lastLoginAt: row.lastLoginAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

function toVehicle(row: VehicleRow): AdminVehicleView {
  return {
    id: row.id,
    callSign: row.callSign,
    type: row.type,
    unitId: row.unitId,
    maxSpeedKmh: row.maxSpeedKmh,
    isActive: row.isActive,
    createdAt: row.createdAt.toISOString(),
    deviceSerial: row.deviceSerial,
  };
}

function toDevice(row: DeviceRow): AdminDeviceView {
  return {
    id: row.id,
    serial: row.serial,
    model: row.model,
    keyPrefix: row.keyPrefix,
    isRevoked: row.isRevoked,
    lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
    batteryPct: row.batteryPct,
    createdAt: row.createdAt.toISOString(),
    assignment:
      row.assignment === null
        ? null
        : {
            vehicleId: row.assignment.vehicleId,
            callSign: row.assignment.callSign,
            startedAt: row.assignment.startedAt.toISOString(),
          },
  };
}

/**
 * Traduit une valeur déjà prise en 409, en nommant le champ.
 *
 * 409 et non 422 : la requête est bien formée, c'est l'état du système qui la
 * refuse. La nuance compte pour l'interface — « corrigez la saisie » et « ce
 * nom existe déjà » n'appellent pas la même correction.
 */
function rejectDuplicate(error: unknown): never {
  if (error instanceof Duplicate) {
    throw new HttpError(409, 'CONFLICT', 'valeur déjà utilisée', {
      details: [{ path: error.field, message: 'déjà utilisé' }],
      logDetail: `doublon sur ${error.field}`,
    });
  }

  throw error;
}

export function createDirectoryRouter(deps: {
  authenticate: () => RequestHandler;
  repository: DirectoryRepository;
  audit: AuditWriter;
  now?: () => Date;
}): Router {
  const router = Router();
  const audited = createAudited(deps.audit);
  const json = jsonBody('form');
  const now = deps.now ?? ((): Date => new Date());

  /** Vérifie qu'une unité visée existe. 422 : c'est la saisie qui est fautive. */
  async function assertUnit(unitId: string): Promise<void> {
    if (await deps.repository.unitExists(unitId)) return;

    throw new HttpError(422, 'VALIDATION_FAILED', 'requête invalide', {
      details: [{ path: 'unitId', message: 'unité inconnue' }],
      logDetail: `unité inconnue : ${unitId}`,
    });
  }

  /* ---------------------------------------------------------------------
   * Répertoires, lisibles par tous ceux qui lisent la carte
   * ------------------------------------------------------------------ */

  router.get(
    '/units',
    deps.authenticate(),
    requirePermission('read', 'unit'),
    handle(async (req, res) => {
      parseQuery(noQuery, req.query);

      const rows = await deps.repository.units();

      const units: UnitView[] = rows.map((row) => ({
        id: row.id,
        code: row.code,
        name: row.name,
        parentId: row.parentId,
      }));

      // L'organigramme entier, sans filtre de portée : il n'y a rien de sensible
      // dans le nom d'une unité, et une arborescence amputée de ses ancêtres ne
      // se dessine pas — un opérateur verrait sa compagnie sans savoir de quel
      // groupement elle relève.
      res.json({ units });
    }),
  );

  router.get(
    '/vehicles',
    deps.authenticate(),
    requirePermission('read', 'vehicle'),
    handle(async (req, res) => {
      parseQuery(noQuery, req.query);
      const scope = await sessionOf(req).scope();

      /*
       * Le répertoire des véhicules, **filtré par la portée**.
       *
       * C'est la route qui manquait à l'écran d'historique : l'`ANALYSTE` a
       * `read vehicle` mais pas `read position`, et l'instantané de flotte lui
       * est donc fermé (tâche 7.10). Ici il obtient de quoi choisir un
       * véhicule — un indicatif et un identifiant — sans rien apprendre de sa
       * position courante.
       */
      const rows = await deps.repository.vehicles(scope.all ? null : scope.unitIds);

      res.json({ vehicles: rows.map(toVehicle) });
    }),
  );

  /* ---------------------------------------------------------------------
   * Comptes
   * ------------------------------------------------------------------ */

  router.get(
    '/admin/users',
    deps.authenticate(),
    requirePermission('read', 'user'),
    handle(async (req, res) => {
      parseQuery(noQuery, req.query);

      res.json({ users: (await deps.repository.users()).map(toUser) });
    }),
  );

  router.post(
    '/admin/users',
    deps.authenticate(),
    requirePermission('create', 'user'),
    json,
    audited('USER_CREATE', (req) => ({
      targetType: 'user',
      targetId: req.createdUser?.id ?? null,
      // L'identifiant et le rôle, jamais le mot de passe.
      metadata: {
        username: req.createdUser?.username ?? '',
        role: req.createdUser?.role ?? '',
      },
    })),
    handle(async (req, res) => {
      const body: CreateUserInput = parseBody(createUserSchema, req.body);

      await assertUnit(body.unitId);

      /*
       * Le mot de passe est **engendré ici**, jamais choisi par l'appelant.
       *
       * Un mot de passe transmis dans une requête d'administration traverserait
       * les journaux du proxy et l'historique de l'outil qui l'a envoyée ; et
       * laisser un administrateur en choisir un l'exposerait à en réemployer un.
       * Celui-ci est aléatoire, rendu une fois, et son changement est imposé à
       * la première connexion (SECURITY.md §1).
       */
      const temporaryPassword = generateTemporaryPassword();

      const created = await deps.repository
        .createUser({
          username: body.username,
          fullName: body.fullName,
          role: body.role,
          unitId: body.unitId,
          passwordHash: await hashSecret(temporaryPassword),
        })
        .catch(rejectDuplicate);

      req.createdUser = { id: created.id, username: created.username, role: created.role };

      res.status(201).json({ user: toUser(created), temporaryPassword });
    }),
  );

  router.patch(
    '/admin/users/:id',
    deps.authenticate(),
    requirePermission('update', 'user'),
    json,
    /*
     * Deux actions pour une seule route.
     *
     * Désactiver un compte n'est pas le modifier : c'est le geste par lequel on
     * ferme un accès, et SECURITY.md §6 lui donne son propre mot
     * (`USER_DISABLE`). Les confondre obligerait, lors d'une relecture
     * d'incident, à ouvrir chaque `USER_UPDATE` pour savoir lesquels étaient des
     * fermetures.
     */
    audited('USER_UPDATE', (req) =>
      req.updatedUser?.disabled === true
        ? null
        : {
            targetType: 'user',
            targetId: req.updatedUser?.id ?? null,
            metadata: { fields: req.updatedUser?.fields ?? [] },
          },
    ),
    audited('USER_DISABLE', (req) =>
      req.updatedUser?.disabled === true
        ? { targetType: 'user', targetId: req.updatedUser.id, metadata: {} }
        : null,
    ),
    handle(async (req, res) => {
      const { id } = parseParams(idParams, req.params);
      const body: UpdateUserInput = parseBody(updateUserSchema, req.body);
      const { user } = sessionOf(req);

      if (body.unitId !== undefined) await assertUnit(body.unitId);

      /*
       * Un administrateur ne se retire ni son rôle ni son accès.
       *
       * C'est la seule façon de se fermer la porte de l'extérieur : le compte
       * qui vient de se rétrograder n'a plus le droit de se rétablir, et il
       * faudrait ouvrir la base pour réparer. La règle porte sur l'acteur, pas
       * sur le rôle visé — un administrateur peut parfaitement rétrograder un
       * autre administrateur.
       */
      if (id === user.id && (body.role !== undefined || body.isActive === false)) {
        throw new HttpError(422, 'VALIDATION_FAILED', 'requête invalide', {
          details: [
            { path: 'role', message: 'un administrateur ne peut pas se rétrograder lui-même' },
          ],
          logDetail: `${user.username} : tentative d'auto-rétrogradation`,
        });
      }

      const updated = await deps.repository.updateUser(id, body).catch(rejectDuplicate);
      if (updated === null) throw notFound('ressource introuvable', `compte inconnu : ${id}`);

      req.updatedUser = {
        id: updated.id,
        fields: Object.keys(body).sort(),
        disabled: body.isActive === false,
      };

      res.json(toUser(updated));
    }),
  );

  router.post(
    '/admin/users/:id/password',
    deps.authenticate(),
    requirePermission('update', 'user'),
    audited('USER_UPDATE', (req) => ({
      targetType: 'user',
      targetId: typeof req.params['id'] === 'string' ? req.params['id'] : null,
      // Le fait, pas le secret : le journal dit qu'un mot de passe a été remis,
      // jamais lequel.
      metadata: { fields: ['motDePasse'] },
    })),
    handle(async (req, res) => {
      const { id } = parseParams(idParams, req.params);

      const temporaryPassword = generateTemporaryPassword();

      const updated = await deps.repository.resetPassword(id, await hashSecret(temporaryPassword));
      if (updated === null) throw notFound('ressource introuvable', `compte inconnu : ${id}`);

      // Les sessions en cours ne sont **pas** révoquées ici, contrairement à un
      // changement de mot de passe par l'intéressé : celui-ci ignore peut-être
      // que son accès a été réinitialisé, et le déconnecter en pleine veille
      // sans qu'il puisse se reconnecter — il n'a pas encore le nouveau
      // secret — serait pire que le laisser finir sa vacation.
      res.json({ user: toUser(updated), temporaryPassword });
    }),
  );

  /* ---------------------------------------------------------------------
   * Véhicules
   * ------------------------------------------------------------------ */

  router.post(
    '/admin/vehicles',
    deps.authenticate(),
    requirePermission('create', 'vehicle'),
    json,
    handle(async (req, res) => {
      const body: CreateVehicleInput = parseBody(createVehicleSchema, req.body);

      await assertUnit(body.unitId);

      const created = await deps.repository.createVehicle(body).catch(rejectDuplicate);

      res.status(201).json(toVehicle(created));
    }),
  );

  router.patch(
    '/admin/vehicles/:id',
    deps.authenticate(),
    requirePermission('update', 'vehicle'),
    json,
    handle(async (req, res) => {
      const { id } = parseParams(idParams, req.params);
      const body: UpdateVehicleInput = parseBody(updateVehicleSchema, req.body);

      if (body.unitId !== undefined) await assertUnit(body.unitId);

      const updated = await deps.repository.updateVehicle(id, body).catch(rejectDuplicate);
      if (updated === null) throw notFound('ressource introuvable', `véhicule inconnu : ${id}`);

      res.json(toVehicle(updated));
    }),
  );

  /* ---------------------------------------------------------------------
   * Terminaux
   * ------------------------------------------------------------------ */

  router.get(
    '/admin/devices',
    deps.authenticate(),
    requirePermission('read', 'device'),
    handle(async (req, res) => {
      parseQuery(noQuery, req.query);

      res.json({ devices: (await deps.repository.devices()).map(toDevice) });
    }),
  );

  router.post(
    '/admin/devices',
    deps.authenticate(),
    requirePermission('create', 'device'),
    json,
    handle(async (req, res) => {
      const body: CreateDeviceInput = parseBody(createDeviceSchema, req.body);

      const { device, key } = await issueKey((keyHash, keyPrefix) =>
        deps.repository
          .createDevice({
            serial: body.serial,
            model: body.model ?? null,
            keyHash,
            keyPrefix,
          })
          .then((row) => row),
      );

      res.status(201).json({ device: toDevice(device), key });
    }),
  );

  router.post(
    '/admin/devices/:id/rotate-key',
    deps.authenticate(),
    requirePermission('update', 'device'),
    audited('DEVICE_KEY_ROTATE', (req) => ({
      targetType: 'device',
      targetId: typeof req.params['id'] === 'string' ? req.params['id'] : null,
      // Le préfixe, jamais la clé : il identifie la clé sans permettre de s'en
      // servir, et c'est exactement ce qu'une relecture d'incident demande.
      metadata: { keyPrefix: req.rotatedDevice?.keyPrefix ?? '' },
    })),
    handle(async (req, res) => {
      const { id } = parseParams(idParams, req.params);

      const existing = await deps.repository.findDevice(id);
      if (existing === null) throw notFound('ressource introuvable', `terminal inconnu : ${id}`);

      const { device, key } = await issueKey(async (keyHash, keyPrefix) => {
        const rotated = await deps.repository.rotateKey(id, keyHash, keyPrefix);
        if (rotated === null) throw notFound('ressource introuvable', `terminal disparu : ${id}`);

        return rotated;
      });

      req.rotatedDevice = { keyPrefix: device.keyPrefix };

      res.json({ device: toDevice(device), key });
    }),
  );

  router.post(
    '/admin/devices/:id/revoke',
    deps.authenticate(),
    requirePermission('update', 'device'),
    audited('DEVICE_REVOKE', (req) => ({
      targetType: 'device',
      targetId: typeof req.params['id'] === 'string' ? req.params['id'] : null,
      metadata: {},
    })),
    handle(async (req, res) => {
      const { id } = parseParams(idParams, req.params);

      const revoked = await deps.repository.revokeDevice(id);
      if (revoked === null) throw notFound('ressource introuvable', `terminal inconnu : ${id}`);

      // La révocation ne ferme pas l'affectation : le terminal reste rattaché à
      // son véhicule, il ne peut simplement plus émettre. C'est ce qui permet de
      // le remettre en service par une rotation de clé sans avoir à refaire le
      // lien — et l'historique d'affectation ne porte pas de trou.
      res.json(toDevice(revoked));
    }),
  );

  router.post(
    '/admin/devices/:id/assignment',
    deps.authenticate(),
    requirePermission('update', 'device'),
    json,
    audited('DEVICE_ASSIGN', (req) => ({
      targetType: 'device',
      targetId: typeof req.params['id'] === 'string' ? req.params['id'] : null,
      metadata: { vehicleId: req.assignedVehicle ?? null },
    })),
    handle(async (req, res) => {
      const { id } = parseParams(idParams, req.params);
      const body: AssignDeviceInput = parseBody(assignDeviceSchema, req.body);

      const assigned = await deps.repository.assignDevice(id, body.vehicleId, now());
      if (assigned === null) throw notFound('ressource introuvable', `terminal inconnu : ${id}`);

      req.assignedVehicle = body.vehicleId;

      res.json(toDevice(assigned));
    }),
  );

  return router;
}

/**
 * Engendre une clé, la hache, et rejoue si le préfixe est déjà pris.
 *
 * La clé en clair ne quitte cette fonction que par sa valeur de retour : ni le
 * dépôt, ni le journal, ni la trace d'audit ne la voient. `schema.prisma` prévoit
 * la collision de préfixe — huit caractères — et demande de rejouer ; c'est fait
 * ici plutôt que dans le dépôt, parce que rejouer suppose de **tirer une
 * nouvelle clé**, ce que le dépôt n'a pas le droit de faire.
 */
async function issueKey<T extends { keyPrefix: string }>(
  write: (keyHash: string, keyPrefix: string) => Promise<T>,
): Promise<{ device: T; key: string }> {
  let lastError: unknown;

  for (let attempt = 0; attempt < KEY_ATTEMPTS; attempt += 1) {
    const { key, prefix } = generateDeviceKey();

    try {
      return { device: await write(await hashSecret(key), prefix), key };
    } catch (error) {
      // Un doublon de **préfixe** se rejoue ; un doublon de numéro de série est
      // une faute de saisie, qui doit remonter telle quelle.
      if (error instanceof Duplicate && error.field.includes('key_prefix')) {
        lastError = error;
        continue;
      }

      throw error;
    }
  }

  throw lastError;
}
