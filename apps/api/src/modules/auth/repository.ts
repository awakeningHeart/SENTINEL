// Accès en base du module d'authentification.
//
// Toutes les écritures de compteur passent par des mises à jour
// **conditionnelles ou atomiques**. Un `SELECT` suivi d'un `UPDATE` laisserait
// une fenêtre entre les deux : cinq tentatives simultanées liraient toutes
// `failed_login_count = 0` et n'en écriraient qu'une, offrant un essai gratuit
// à chaque connexion parallèle.

import { getDb } from '@sentinel/db';

/** Compte tel que l'authentification a besoin de le connaître. */
export type AuthUserRecord = {
  id: string;
  username: string;
  passwordHash: string;
  fullName: string;
  role: 'ADMIN' | 'COMMANDANT' | 'OPERATEUR' | 'ANALYSTE' | 'TERMINAL';
  unitId: string;
  isActive: boolean;
  mustChangePassword: boolean;
  failedLoginCount: number;
  lockedUntil: Date | null;
};

const AUTH_USER_FIELDS = {
  id: true,
  username: true,
  passwordHash: true,
  fullName: true,
  role: true,
  unitId: true,
  isActive: true,
  mustChangePassword: true,
  failedLoginCount: true,
  lockedUntil: true,
} as const;

export type AuthRepository = {
  findByUsername(username: string): Promise<AuthUserRecord | null>;
  findById(id: string): Promise<AuthUserRecord | null>;
  /** Incrémente le compteur d'échecs et renvoie sa nouvelle valeur. */
  registerFailure(userId: string): Promise<number>;
  /** Ferme le compte jusqu'à `until` et remet le compteur à zéro. */
  lock(userId: string, until: Date): Promise<void>;
  /** Connexion réussie : compteur remis à zéro, verrou levé, date consignée. */
  registerSuccess(userId: string, at: Date): Promise<void>;
  updatePassword(userId: string, passwordHash: string): Promise<void>;

  createRefreshToken(input: {
    id: string;
    familyId: string;
    userId: string;
    expiresAt: Date;
  }): Promise<void>;
  /**
   * Consomme le jeton si — et seulement si — il ne l'était pas déjà.
   * Renvoie l'état constaté ; c'est lui qui distingue une rotation d'un rejeu.
   */
  consumeRefreshToken(id: string, at: Date): Promise<ConsumeOutcome>;
  revokeFamily(familyId: string, at: Date): Promise<void>;
  revokeAllForUser(userId: string, at: Date): Promise<void>;
};

/**
 * Issue d'une tentative de consommation.
 *
 * `REPLAYED` est le cas qui compte : un jeton déjà consommé qui se représente
 * signifie deux détenteurs pour un même secret (SECURITY.md §1).
 */
export type ConsumeOutcome =
  | { status: 'CONSUMED'; familyId: string; userId: string }
  | { status: 'REPLAYED'; familyId: string }
  | { status: 'UNKNOWN' }
  | { status: 'REVOKED'; familyId: string }
  | { status: 'EXPIRED'; familyId: string };

export function createAuthRepository(): AuthRepository {
  return {
    findByUsername(username: string): Promise<AuthUserRecord | null> {
      return getDb().user.findUnique({ where: { username }, select: AUTH_USER_FIELDS });
    },

    findById(id: string): Promise<AuthUserRecord | null> {
      return getDb().user.findUnique({ where: { id }, select: AUTH_USER_FIELDS });
    },

    async registerFailure(userId: string): Promise<number> {
      const row = await getDb().user.update({
        where: { id: userId },
        // `increment` produit `SET failed_login_count = failed_login_count + 1`,
        // évalué par PostgreSQL : deux tentatives concurrentes comptent deux.
        data: { failedLoginCount: { increment: 1 } },
        select: { failedLoginCount: true },
      });

      return row.failedLoginCount;
    },

    async lock(userId: string, until: Date): Promise<void> {
      // Compteur remis à zéro en même temps que le verrou est posé : à
      // l'expiration des quinze minutes, le compte repart avec cinq essais.
      // Le laisser à cinq reviendrait à verrouiller définitivement au premier
      // échec suivant.
      await getDb().user.update({
        where: { id: userId },
        data: { lockedUntil: until, failedLoginCount: 0 },
      });
    },

    async registerSuccess(userId: string, at: Date): Promise<void> {
      await getDb().user.update({
        where: { id: userId },
        data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: at },
      });
    },

    async updatePassword(userId: string, passwordHash: string): Promise<void> {
      await getDb().user.update({
        where: { id: userId },
        data: { passwordHash, mustChangePassword: false },
      });
    },

    async createRefreshToken(input): Promise<void> {
      await getDb().refreshToken.create({
        data: {
          id: input.id,
          familyId: input.familyId,
          userId: input.userId,
          expiresAt: input.expiresAt,
        },
      });
    },

    async consumeRefreshToken(id: string, at: Date): Promise<ConsumeOutcome> {
      const db = getDb();

      // `updateMany` avec `usedAt: null` dans le `where` : la condition et
      // l'écriture sont une seule instruction SQL. Deux rafraîchissements
      // simultanés avec le même jeton — un onglet dupliqué, un client qui
      // réessaie — ne peuvent pas réussir tous les deux, et le second est
      // traité comme le rejeu qu'il est.
      const consumed = await db.refreshToken.updateMany({
        where: { id, usedAt: null, revokedAt: null, expiresAt: { gt: at } },
        data: { usedAt: at },
      });

      if (consumed.count === 1) {
        const row = await db.refreshToken.findUnique({
          where: { id },
          select: { familyId: true, userId: true },
        });

        // La ligne vient d'être écrite ; son absence signalerait une
        // suppression concurrente, traitée comme un jeton inconnu.
        return row
          ? { status: 'CONSUMED', familyId: row.familyId, userId: row.userId }
          : { status: 'UNKNOWN' };
      }

      const row = await db.refreshToken.findUnique({
        where: { id },
        select: { familyId: true, usedAt: true, revokedAt: true, expiresAt: true },
      });

      if (!row) return { status: 'UNKNOWN' };
      if (row.revokedAt !== null) return { status: 'REVOKED', familyId: row.familyId };
      if (row.usedAt !== null) return { status: 'REPLAYED', familyId: row.familyId };
      return { status: 'EXPIRED', familyId: row.familyId };
    },

    async revokeFamily(familyId: string, at: Date): Promise<void> {
      await getDb().refreshToken.updateMany({
        where: { familyId, revokedAt: null },
        data: { revokedAt: at },
      });
    },

    async revokeAllForUser(userId: string, at: Date): Promise<void> {
      await getDb().refreshToken.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: at },
      });
    },
  };
}
