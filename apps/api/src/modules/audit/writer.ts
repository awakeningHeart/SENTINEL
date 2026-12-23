// Écriture du journal d'audit (TASKS.md 2.6, SECURITY.md §6).
//
// Trois règles tiennent tout ce fichier :
//
//   1. **Une écriture d'audit ne fait jamais échouer la requête qu'elle
//      décrit.** Un journal indisponible ne doit pas empêcher un opérateur
//      d'acquitter une alerte pendant un incident. L'échec est bruyant dans
//      les journaux applicatifs, mais il n'est pas propagé.
//
//   2. **`metadata` ne contient jamais de donnée sensible.** Ni mot de passe,
// ni jeton, ni coordonnée. Ce qu'on y écrit, c'est de
//      quoi rejouer une décision : quelle ressource, quelle période, quel
//      format — pas ce que la ressource contenait.
//
//   3. **La table refuse toute modification.** La migration
//      `audit_log_append_only` pose des triggers qui rejettent `UPDATE`,
//      `DELETE` et `TRUNCATE`. Ce module n'expose donc que l'écriture : il n'y
//      a rien d'autre à exposer.

import { Prisma, getDb } from '@sentinel/db';
import type { AuditAction } from '@sentinel/shared';
import type { Request } from 'express';

import { logger } from '../../logger';

/**
 * Valeur admise dans `metadata`.
 *
 * Restreinte au JSON, et pas par purisme : `unknown` laisserait passer une
 * `Date`, une instance de classe ou une valeur circulaire, que la colonne
 * `jsonb` accepterait mal ou déformerait en silence. Une trace d'audit qui se
 * relit mal ne vaut pas mieux qu'une trace absente.
 */
export type JsonValue =
  string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue };

export type AuditMetadata = Readonly<Record<string, JsonValue>>;

export type AuditRecord = {
  action: AuditAction;
  /** Nul pour un événement sans auteur identifié — un échec de connexion sur un compte inconnu. */
  actorId?: string | null;
  targetType?: string | null;
  targetId?: string | null;
  metadata?: AuditMetadata | null;
  ip?: string | null;
};

export type AuditWriter = (record: AuditRecord) => Promise<void>;

export function createAuditWriter(): AuditWriter {
  return async (record: AuditRecord): Promise<void> => {
    try {
      await getDb().auditLog.create({
        data: {
          action: record.action,
          actorId: record.actorId ?? null,
          targetType: record.targetType ?? null,
          targetId: record.targetId ?? null,
          // `Prisma.DbNull` et non `null` : sur une colonne `jsonb` nullable,
          // Prisma distingue le NULL SQL (absence de métadonnées) du JSON
          // `null` (métadonnées présentes, valant `null`). C'est le premier
          // qu'on veut — une trace sans détail n'a pas de détail.
          metadata: record.metadata ?? Prisma.DbNull,
          ip: record.ip ?? null,
        },
      });
    } catch (error) {
      // Perdre une trace est un incident en soi : SECURITY.md §6 fait du
      // journal une garantie, pas un agrément. On le signale au niveau le plus
      // fort, sans interrompre l'opération en cours.
      logger.error(
        {
          action: record.action,
          errorType: error instanceof Error ? error.name : 'erreur inconnue',
        },
        "écriture du journal d'audit impossible",
      );
    }
  };
}

/**
 * Adresse de l'appelant, telle qu'elle sera consignée.
 *
 * `req.ip` tient compte de `trust proxy` : derrière le reverse proxy du poste
 * de commandement, sans ce réglage, toutes les tentatives paraîtraient venir
 * de la même adresse — et SECURITY.md §1 demande explicitement que l'IP figure
 * au journal des échecs de connexion.
 */
export function callerIp(req: Request): string | null {
  return req.ip ?? null;
}
