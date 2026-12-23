// Taille des corps de requête (TASKS.md 8.1).
//
// Trois paliers, déclarés ici et nulle part ailleurs. Ils étaient jusqu'à
// présent une constante `MAX_BODY` recopiée dans chaque routeur : six copies,
// trois valeurs, et aucun endroit où lire la règle. Le jour où l'on ajoute un
// module, la question « combien ? » doit avoir une réponse écrite plutôt qu'un
// voisin à imiter.
//
// Le plafond n'est pas une optimisation : `body-parser` accumule le corps en
// mémoire avant de le remettre à la route. Sans limite, une requête suffit à
// faire tomber le processus, et le poste de commandement avec lui.

import express from 'express';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

import { HttpError } from './errors';

/**
 * Ce qu'une route accepte, selon ce qu'elle reçoit.
 *
 * Les valeurs sont des chaînes parce que `body-parser` les comprend ainsi, et
 * `MAX_REQUEST_BYTES` en est la traduction en octets — les deux doivent rester
 * d'accord, ce que le test de durcissement vérifie.
 */
export const BODY_LIMITS = {
  /** Identifiants et mots de passe : quelques dizaines d'octets, jamais plus. */
  credentials: '4kb',
  /** Formulaires : un compte, un véhicule, un message codé, une règle d'alerte. */
  form: '8kb',
  /**
   * Géométries : un polygone de zone peut porter cinq cents sommets
   * (`GEOFENCE_MAX_VERTICES`), une annotation de secteur autant.
   */
  geometry: '256kb',
} as const;

export type BodyTier = keyof typeof BODY_LIMITS;

/** Le plus haut palier, en octets : aucune route de l'API n'accepte davantage. */
export const MAX_REQUEST_BYTES = 256 * 1_024;

/** Analyseur JSON borné au palier demandé. */
export function jsonBody(tier: BodyTier): RequestHandler {
  return express.json({ limit: BODY_LIMITS[tier] });
}

/**
 * Plafond global, appliqué avant toute route.
 *
 * Il ne remplace pas les paliers — il les couvre. Une route qui monterait un
 * analyseur trop généreux, ou qui lirait le flux elle-même, reste tenue par
 * cette borne ; et un corps annoncé à cent mégaoctets est refusé **avant**
 * d'être lu, sur son seul en-tête, plutôt qu'après avoir été accumulé.
 *
 * `Content-Length` peut mentir, ou manquer (`Transfer-Encoding: chunked`) :
 * c'est pourquoi les paliers restent la vraie défense. Celui-ci écarte le cas
 * grossier au moindre coût.
 */
export function contentLengthGuard(maxBytes = MAX_REQUEST_BYTES): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const header = req.get('content-length');
    if (header === undefined) {
      next();
      return;
    }

    const length = Number(header);
    if (Number.isFinite(length) && length > maxBytes) {
      next(
        new HttpError(413, 'BAD_REQUEST', 'corps de requête trop volumineux', {
          logDetail: `${length} octets annoncés, plafond ${maxBytes}`,
        }),
      );
      return;
    }

    next();
  };
}
