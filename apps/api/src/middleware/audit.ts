// Écriture automatique du journal sur les actions sensibles (TASKS.md 2.6).
//
// Déclaratif au niveau de la route :
//
// ```ts
// router.get(
//   '/positions/export',
//   authenticate(),
//   requirePermission('export', 'history'),
//   audited('EXPORT_HISTORY', (req) => ({
//     targetType: 'vehicle',
//     targetId: req.query.vehicleId,
//     metadata: { from: req.query.from, to: req.query.to, format: req.query.format },
//   })),
//   handler,
// );
// ```
//
// Deux décisions structurent ce fichier.
//
// **La trace est écrite après la réponse, et seulement si elle a abouti.** Un
// export refusé en 403 n'est pas un export ; le consigner comme tel rendrait
// le journal inutilisable le jour où il faut établir qui a réellement extrait
// quoi. Les refus sont journalisés séparément, à l'endroit qui les prononce.
//
// **L'écriture ne bloque pas la réponse.** `res.on('finish')` se déclenche une
// fois les octets partis : la latence perçue est inchangée, et une base lente
// ne retient pas un opérateur. La contrepartie est assumée — un processus tué
// entre l'envoi et l'écriture perd la trace, ce qu'aucune écriture synchrone
// ne réglerait vraiment sans transaction distribuée.

import type { AuditAction } from '@sentinel/shared';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

import { logger } from '../logger';
import type { AuditMetadata, AuditWriter } from '../modules/audit/writer';
import { callerIp } from '../modules/audit/writer';

/** Ce que la route ajoute à la trace, en plus de l'auteur et de l'adresse. */
export type AuditDetails = {
  targetType?: string | null;
  targetId?: string | null;
  /** Jamais de position, de mot de passe ni de jeton. */
  metadata?: AuditMetadata | null;
};

/**
 * Ce que la route consigne, ou `null` pour ne rien consigner.
 *
 * Le `null` couvre les routes dont **certaines** issues seulement méritent une
 * trace : `POST /messages` journalise une diffusion — un acte dont la portée
 * dépasse son destinataire — et pas un message individuel. Sans lui, il faudrait
 * ou bien journaliser les deux, ou bien écrire la trace à la main dans le
 * contrôleur, sur le chemin de la réponse, en perdant le report après `finish`.
 */
export type AuditExtractor = (req: Request, res: Response) => AuditDetails | null;

export function createAudited(write: AuditWriter) {
  return function audited(action: AuditAction, extract?: AuditExtractor): RequestHandler {
    return (req: Request, res: Response, next: NextFunction): void => {
      res.on('finish', () => {
        if (res.statusCode >= 400) return;

        // L'extraction est faite ici, une fois la réponse partie : elle peut
        // lire ce que le contrôleur a posé sur la requête (le nombre de lignes
        // exportées, par exemple). Une extraction qui échoue ne doit pas
        // devenir une exception dans un gestionnaire d'événement, où plus
        // personne ne la rattraperait.
        let details: AuditDetails | null;
        try {
          // `undefined` — aucun extracteur — vaut « pas de détail » ; `null`
          // — extracteur ayant décidé de se taire — vaut « pas de trace ». Les
          // deux sont volontairement distincts.
          details = extract === undefined ? {} : extract(req, res);
        } catch (error) {
          logger.error(
            { action, errorType: error instanceof Error ? error.name : 'erreur inconnue' },
            "extraction d'audit impossible",
          );
          details = {};
        }

        if (details === null) return;

        // Le `.catch` n'est pas une redondance avec celui de l'écrivain. On
        // est ici dans un gestionnaire d'événement : plus aucun `try` de la
        // pile Express ne couvre ce code, et une promesse rejetée sans
        // rattrapage devient un `unhandledRejection` — que Node traite par
        // défaut en terminant le processus. Le journal ferait alors tomber la
        // console qu'il est censé documenter.
        write({
          action,
          actorId: req.session?.user.id ?? null,
          ip: callerIp(req),
          targetType: details.targetType ?? null,
          targetId: details.targetId ?? null,
          metadata: details.metadata ?? null,
        }).catch((error: unknown) => {
          logger.error(
            { action, errorType: error instanceof Error ? error.name : 'erreur inconnue' },
            "écriture d'audit rejetée",
          );
        });
      });

      next();
    };
  };
}
