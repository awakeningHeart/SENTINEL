// Contrôle d'autorisation (TASKS.md 2.2).
//
// « Tout accès à une ressource passe par une vérification de permission
// explicite (`can(user, action, resource)`), jamais par un simple
// `if (user.role === 'ADMIN')` éparpillé dans les contrôleurs. »
//
// Ce middleware ne tranche que la question catégorielle : ce rôle a-t-il le
// droit de faire cette action sur ce type de ressource. Il ne dit rien de
// l'instance visée — c'est le travail de la portée par unité
// (`assertUnitVisible`). Les deux sont nécessaires, et il faut se garder de
// prendre l'un pour l'autre : un `OPERATEUR` a le droit de lire un véhicule,
// la question restante est lequel.

import { can } from '@sentinel/shared';
import type { Action, Resource } from '@sentinel/shared';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

import { forbidden, notFound } from '../http/errors';
import { sessionOf } from './authenticate';
import type { UnitScope } from '../modules/scope/visible-units';
import { isUnitVisible } from '../modules/scope/visible-units';

export function requirePermission(action: Action, resource: Resource): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const { user } = sessionOf(req);

    if (!can(user, action, resource)) {
      next(
        forbidden(
          'FORBIDDEN',
          'action non autorisée',
          `${user.username} (${user.role}) : ${action} ${resource}`,
        ),
      );
      return;
    }

    next();
  };
}

/**
 * Vérifie qu'une ressource tombe dans la portée de l'utilisateur.
 *
 * **Lève une 404, jamais une 403.** Répondre « interdit » sur un identifiant
 * appartenant à une autre unité confirmerait son existence : en énumérant des
 * UUID, on distinguerait alors les ressources réelles des inexistantes, et on
 * apprendrait au passage la taille de la flotte adverse. Pour un utilisateur
 * hors portée, la ressource n'existe pas — c'est la seule réponse qui ne dise
 * rien.
 *
 * Cette fonction est le dernier filet, pas le contrôle principal : une requête
 * correctement écrite filtre déjà en SQL (`unitScopeFilter`) et ne trouve rien
 * à passer ici. Elle couvre les lectures par clé primaire, où le filtre ne
 * s'applique pas naturellement.
 */
export function assertUnitVisible(scope: UnitScope, unitId: string | null | undefined): void {
  if (unitId !== null && unitId !== undefined && isUnitVisible(scope, unitId)) return;

  throw notFound('ressource introuvable', `unité hors portée : ${unitId ?? 'aucune'}`);
}
