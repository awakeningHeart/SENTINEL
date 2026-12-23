// Dépôt d'authentification en mémoire, pour éprouver le service sans base.
//
// Il reproduit la seule propriété du dépôt réel dont dépend la correction du
// service : `consumeRefreshToken` est **atomique et conditionnelle**. Deux
// appels sur le même jeton ne peuvent pas réussir tous les deux — c'est ce qui
// distingue une rotation d'un rejeu, et un faux qui l'ignorerait ferait passer
// des tests que la vraie base recalerait.
//
// Les scénarios contre PostgreSQL sont dans `auth.db.test.ts`.

import type {
  AuthRepository,
  AuthUserRecord,
  ConsumeOutcome,
} from '../../src/modules/auth/repository';

export type FakeUserSeed = Partial<AuthUserRecord> & { username: string; passwordHash: string };

type TokenRow = {
  id: string;
  familyId: string;
  userId: string;
  expiresAt: Date;
  usedAt: Date | null;
  revokedAt: Date | null;
};

export type FakeAuthRepository = AuthRepository & {
  readonly users: Map<string, AuthUserRecord>;
  readonly tokens: Map<string, TokenRow>;
  user(username: string): AuthUserRecord;
};

let counter = 0;
const nextId = (): string => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`;

export function createFakeAuthRepository(seeds: FakeUserSeed[]): FakeAuthRepository {
  const users = new Map<string, AuthUserRecord>();
  const tokens = new Map<string, TokenRow>();

  for (const seed of seeds) {
    const record: AuthUserRecord = {
      id: seed.id ?? nextId(),
      username: seed.username,
      passwordHash: seed.passwordHash,
      fullName: seed.fullName ?? seed.username,
      role: seed.role ?? 'OPERATEUR',
      unitId: seed.unitId ?? '11111111-1111-4111-8111-111111111111',
      isActive: seed.isActive ?? true,
      mustChangePassword: seed.mustChangePassword ?? false,
      failedLoginCount: seed.failedLoginCount ?? 0,
      lockedUntil: seed.lockedUntil ?? null,
    };

    users.set(record.id, record);
  }

  function byUsername(username: string): AuthUserRecord | null {
    for (const record of users.values()) {
      if (record.username === username) return record;
    }
    return null;
  }

  return {
    users,
    tokens,

    user(username: string): AuthUserRecord {
      const record = byUsername(username);
      if (!record) throw new Error(`compte de test absent : ${username}`);
      return record;
    },

    findByUsername(username: string): Promise<AuthUserRecord | null> {
      const record = byUsername(username);
      return Promise.resolve(record ? { ...record } : null);
    },

    findById(id: string): Promise<AuthUserRecord | null> {
      const record = users.get(id);
      return Promise.resolve(record ? { ...record } : null);
    },

    registerFailure(userId: string): Promise<number> {
      const record = users.get(userId);
      if (!record) throw new Error(`compte inconnu : ${userId}`);

      record.failedLoginCount += 1;
      return Promise.resolve(record.failedLoginCount);
    },

    lock(userId: string, until: Date): Promise<void> {
      const record = users.get(userId);
      if (record) {
        record.lockedUntil = until;
        record.failedLoginCount = 0;
      }
      return Promise.resolve();
    },

    registerSuccess(userId: string): Promise<void> {
      const record = users.get(userId);
      if (record) {
        record.failedLoginCount = 0;
        record.lockedUntil = null;
      }
      return Promise.resolve();
    },

    updatePassword(userId: string, passwordHash: string): Promise<void> {
      const record = users.get(userId);
      if (record) {
        record.passwordHash = passwordHash;
        record.mustChangePassword = false;
      }
      return Promise.resolve();
    },

    createRefreshToken(input): Promise<void> {
      tokens.set(input.id, {
        id: input.id,
        familyId: input.familyId,
        userId: input.userId,
        expiresAt: input.expiresAt,
        usedAt: null,
        revokedAt: null,
      });
      return Promise.resolve();
    },

    consumeRefreshToken(id: string, at: Date): Promise<ConsumeOutcome> {
      const row = tokens.get(id);
      if (!row) return Promise.resolve({ status: 'UNKNOWN' });

      if (row.revokedAt !== null) {
        return Promise.resolve({ status: 'REVOKED', familyId: row.familyId });
      }
      if (row.usedAt !== null) {
        return Promise.resolve({ status: 'REPLAYED', familyId: row.familyId });
      }
      if (row.expiresAt <= at) {
        return Promise.resolve({ status: 'EXPIRED', familyId: row.familyId });
      }

      row.usedAt = at;
      return Promise.resolve({ status: 'CONSUMED', familyId: row.familyId, userId: row.userId });
    },

    revokeFamily(familyId: string, at: Date): Promise<void> {
      for (const row of tokens.values()) {
        if (row.familyId === familyId && row.revokedAt === null) row.revokedAt = at;
      }
      return Promise.resolve();
    },

    revokeAllForUser(userId: string, at: Date): Promise<void> {
      for (const row of tokens.values()) {
        if (row.userId === userId && row.revokedAt === null) row.revokedAt = at;
      }
      return Promise.resolve();
    },
  };
}
