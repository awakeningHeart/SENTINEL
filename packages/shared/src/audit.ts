// Vocabulaire du journal d'audit (SECURITY.md §6, TASKS.md 2.6).
//
// Une liste fermée, partagée entre le serveur qui écrit et l'interface qui
// filtre. `AuditLog.action` est une colonne `text` en base — le journal doit
// pouvoir accueillir un événement d'une version plus récente sans qu'une
// migration d'énumération soit nécessaire — mais rien de ce que **nous**
// écrivons ne sort de cette liste : une action mal orthographiée deviendrait
// invisible au filtrage, donc absente des relectures d'incident.
//
// Les actions des phases suivantes y figurent déjà, celles que SECURITY.md §6
// impose au minimum. Les déclarer maintenant coûte une ligne ; les découvrir
// au moment d'écrire la route conduit à en oublier.

import { z } from 'zod';

export const AUDIT_ACTIONS = [
  // --- Sessions (phase 2) --------------------------------------------------
  'LOGIN',
  'LOGIN_FAILED',
  /** Compte refusé alors que le mot de passe était bon : désactivé, ou rôle machine. */
  'LOGIN_DENIED',
  'LOGOUT',
  /** 5 échecs consécutifs : le compte se ferme pour 15 minutes. */
  'ACCOUNT_LOCKED',
  'PASSWORD_CHANGED',
  /**
   * Un jeton de rafraîchissement déjà consommé s'est représenté. Deux
   * détenteurs pour un même secret : la famille entière est révoquée.
   */
  'REFRESH_REPLAYED',
  /** Consultation du journal lui-même — elle laisse une trace comme le reste. */
  'AUDIT_VIEW',

  // --- Données (phases 3 et suivantes) -------------------------------------
  'VIEW_HISTORY',
  'EXPORT_HISTORY',
  'GEOFENCE_CREATE',
  'GEOFENCE_UPDATE',
  'GEOFENCE_DELETE',
  'DEVICE_KEY_ROTATE',
  'DEVICE_REVOKE',
  /**
   * Réaffectation d'un terminal à un autre véhicule (TASKS.md 7.13).
   *
   * Ajoutée au vocabulaire parce que l'acte est plus lourd qu'il n'en a l'air :
   * il décide à quel véhicule seront attribuées les positions qui suivront.
   * SECURITY.md §6 ne l'impose pas, mais une trace d'incident qui ne dirait pas
   * quand un terminal a changé de véhicule serait ininterprétable.
   */
  'DEVICE_ASSIGN',
  'USER_CREATE',
  'USER_UPDATE',
  'USER_DISABLE',
  'RULE_UPDATE',
  'BROADCAST_MESSAGE',
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const auditActionSchema = z.enum(AUDIT_ACTIONS);

/**
 * Filtres de `GET /admin/audit`.
 *
 * Pagination par curseur et non par décalage : le journal grossit pendant
 * qu'on le lit, et un `OFFSET` ferait sauter ou répéter des lignes au fil des
 * pages — sur un journal d'audit, l'un comme l'autre est inacceptable.
 */
export const auditQuerySchema = z
  .object({
    actorId: z.uuid().optional(),
    action: auditActionSchema.optional(),
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
    /** Identifiant de la dernière ligne déjà reçue ; la suite est plus ancienne. */
    before: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict()
  .refine((query) => query.from === undefined || query.to === undefined || query.from <= query.to, {
    message: 'fenêtre temporelle inversée',
    path: ['from'],
  });

export type AuditQuery = z.infer<typeof auditQuerySchema>;

/** Une ligne du journal, telle que l'API la renvoie. */
export type AuditEntry = {
  readonly id: string;
  readonly actorId: string | null;
  readonly action: string;
  readonly targetType: string | null;
  readonly targetId: string | null;
  readonly metadata: unknown;
  readonly ip: string | null;
  readonly createdAt: string;
};

/**
 * Schémas de lecture du journal.
 *
 * `action` est une **chaîne libre**, pas l'énumération : la colonne l'est aussi,
 * pour que le journal puisse accueillir un événement d'une version plus récente
 * sans migration. Un écran qui refuserait de lire une ligne portant une action
 * inconnue rendrait le journal illisible au moment précis où il faut le
 * consulter — après une mise à jour.
 *
 * `metadata` reste `unknown` : chaque action y range ce qui la concerne, et un
 * schéma commun serait faux dès la deuxième.
 */
export const auditEntrySchema: z.ZodType<AuditEntry> = z.object({
  id: z.string(),
  actorId: z.uuid().nullable(),
  action: z.string().min(1),
  targetType: z.string().nullable(),
  targetId: z.string().nullable(),
  metadata: z.unknown(),
  ip: z.string().nullable(),
  createdAt: z.iso.datetime(),
});

/** Réponse de `GET /admin/audit`. Le curseur descend dans le temps. */
export type AuditPage = {
  readonly entries: readonly AuditEntry[];
  readonly nextCursor: string | null;
};

export const auditPageSchema: z.ZodType<AuditPage> = z.object({
  entries: z.array(auditEntrySchema),
  nextCursor: z.string().nullable(),
});
