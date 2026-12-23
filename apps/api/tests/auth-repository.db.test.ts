// Dépôt d'authentification contre un vrai PostgreSQL (TASKS.md 2.1 et 2.5).
//
// Le faux dépôt des tests unitaires reproduit le comportement attendu ; il ne
// prouve pas que le SQL réel le tient. Or tout le module repose sur une
// propriété qui n'existe que côté base : `consumeRefreshToken` doit être
// **atomique**. Si deux requêtes concurrentes pouvaient consommer le même
// jeton, la rotation cesserait de détecter les rejeux — précisément le
// mécanisme que SECURITY.md §1 exige.
//
// Même chose pour le compteur d'échecs : un `SELECT` suivi d'un `UPDATE`
// offrirait un essai gratuit à chaque tentative parallèle, et le verrouillage
// à cinq échecs deviendrait un verrouillage à « cinq échecs séquentiels ».
//
// Prérequis : `pnpm db:up && pnpm db:deploy && pnpm db:seed`.

import { randomUUID } from 'node:crypto';

import { disconnectDb, getDb } from '@sentinel/db';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { createAuthRepository } from '../src/modules/auth/repository';

const db = getDb();
const repository = createAuthRepository();

/** Suffixe propre à cette exécution : deux lancements ne se marchent pas dessus. */
const RUN = randomUUID().slice(0, 8);
const UNIT_CODE = `TEST-AUTH-${RUN}`;

let unitId: string;
let userId: string;

beforeAll(async () => {
  const unit = await db.unit.create({
    data: { code: UNIT_CODE, name: 'Unité de test — dépôt auth' },
    select: { id: true },
  });
  unitId = unit.id;
});

afterEach(async () => {
  // Les jetons partent avec le compte (`onDelete: Cascade`) ; le compte est
  // recréé par chaque cas qui en a besoin.
  await db.user.deleteMany({ where: { unitId } });
});

afterAll(async () => {
  await db.user.deleteMany({ where: { unitId } });
  await db.unit.deleteMany({ where: { id: unitId } });
  await disconnectDb();
});

async function createUser(overrides: { failedLoginCount?: number } = {}): Promise<string> {
  const user = await db.user.create({
    data: {
      username: `test.auth.${RUN}.${randomUUID().slice(0, 8)}`,
      passwordHash: 'empreinte-sans-importance',
      fullName: 'Compte de test',
      role: 'OPERATEUR',
      unitId,
      failedLoginCount: overrides.failedLoginCount ?? 0,
    },
    select: { id: true },
  });

  userId = user.id;
  return user.id;
}

describe('lecture des comptes', () => {
  it("ne rend jamais autre chose que ce dont l'authentification a besoin", async () => {
    const id = await createUser();

    const record = await repository.findById(id);

    expect(record).not.toBeNull();
    expect(Object.keys(record ?? {}).sort()).toEqual(
      [
        'failedLoginCount',
        'fullName',
        'id',
        'isActive',
        'lockedUntil',
        'mustChangePassword',
        'passwordHash',
        'role',
        'unitId',
        'username',
      ].sort(),
    );
  });

  it('rend null sur un identifiant inconnu', async () => {
    expect(await repository.findById('00000000-0000-4000-8000-000000000000')).toBeNull();
    expect(await repository.findByUsername('personne.du.tout')).toBeNull();
  });
});

describe("compteur d'échecs", () => {
  it('incrémente et rend la nouvelle valeur', async () => {
    const id = await createUser();

    expect(await repository.registerFailure(id)).toBe(1);
    expect(await repository.registerFailure(id)).toBe(2);
  });

  /**
   * Le point que le faux dépôt ne peut pas démontrer. Cinq tentatives
   * simultanées doivent compter cinq : sur un `SELECT` puis `UPDATE`, elles
   * liraient toutes zéro et n'en écriraient qu'une.
   */
  it('compte juste sous des tentatives simultanées', async () => {
    const id = await createUser();

    const results = await Promise.all(
      Array.from({ length: 5 }, () => repository.registerFailure(id)),
    );

    // Chaque appel obtient un rang distinct : l'incrément est évalué par
    // PostgreSQL, pas par le processus Node.
    expect([...results].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);

    const record = await repository.findById(id);
    expect(record?.failedLoginCount).toBe(5);
  });

  it('remet le compteur à zéro en posant le verrou', async () => {
    const id = await createUser({ failedLoginCount: 5 });
    const until = new Date(Date.now() + 900_000);

    await repository.lock(id, until);

    const record = await repository.findById(id);
    // Sinon le premier échec suivant l'expiration reverrouillerait aussitôt.
    expect(record?.failedLoginCount).toBe(0);
    expect(record?.lockedUntil?.getTime()).toBe(until.getTime());
  });

  it('lève le verrou et date la connexion en cas de succès', async () => {
    const id = await createUser({ failedLoginCount: 3 });
    await repository.lock(id, new Date(Date.now() + 900_000));

    const at = new Date();
    await repository.registerSuccess(id, at);

    const record = await repository.findById(id);
    expect(record?.lockedUntil).toBeNull();
    expect(record?.failedLoginCount).toBe(0);

    const row = await db.user.findUnique({ where: { id }, select: { lastLoginAt: true } });
    expect(row?.lastLoginAt?.getTime()).toBe(at.getTime());
  });
});

describe('jetons de rafraîchissement', () => {
  const future = (): Date => new Date(Date.now() + 7 * 24 * 3_600_000);

  async function issue(familyId: string, expiresAt = future()): Promise<string> {
    const id = randomUUID();
    await repository.createRefreshToken({ id, familyId, userId, expiresAt });
    return id;
  }

  it('consomme un jeton neuf, une seule fois', async () => {
    await createUser();
    const familyId = randomUUID();
    const id = await issue(familyId);

    const first = await repository.consumeRefreshToken(id, new Date());
    expect(first).toEqual({ status: 'CONSUMED', familyId, userId });

    // Le rejeu : deux détenteurs pour un même secret (SECURITY.md §1).
    const second = await repository.consumeRefreshToken(id, new Date());
    expect(second).toEqual({ status: 'REPLAYED', familyId });
  });

  /**
   * L'invariant central. Un onglet dupliqué, un client qui réessaie, et deux
   * rafraîchissements partent avec le même jeton. Un seul doit aboutir — sinon
   * la rotation produit deux chaînes valides et la détection de rejeu ne
   * détecte plus rien.
   */
  it("n'en laisse réussir qu'un seul sous concurrence", async () => {
    await createUser();
    const id = await issue(randomUUID());
    const at = new Date();

    const outcomes = await Promise.all(
      Array.from({ length: 4 }, () => repository.consumeRefreshToken(id, at)),
    );

    const consumed = outcomes.filter((outcome) => outcome.status === 'CONSUMED');
    const replayed = outcomes.filter((outcome) => outcome.status === 'REPLAYED');

    expect(consumed).toHaveLength(1);
    expect(replayed).toHaveLength(3);
  });

  it('rend UNKNOWN sur un jeton absent', async () => {
    await createUser();

    expect(await repository.consumeRefreshToken(randomUUID(), new Date())).toEqual({
      status: 'UNKNOWN',
    });
  });

  it('rend EXPIRED sur un jeton périmé, sans le consommer', async () => {
    await createUser();
    const familyId = randomUUID();
    const id = await issue(familyId, new Date(Date.now() - 1_000));

    expect(await repository.consumeRefreshToken(id, new Date())).toEqual({
      status: 'EXPIRED',
      familyId,
    });

    const row = await db.refreshToken.findUnique({ where: { id }, select: { usedAt: true } });
    expect(row?.usedAt).toBeNull();
  });

  it('révoque une famille entière et refuse tous ses jetons', async () => {
    await createUser();
    const familyId = randomUUID();
    const [a, b] = [await issue(familyId), await issue(familyId)];
    const other = await issue(randomUUID());

    await repository.revokeFamily(familyId, new Date());

    expect((await repository.consumeRefreshToken(a, new Date())).status).toBe('REVOKED');
    expect((await repository.consumeRefreshToken(b, new Date())).status).toBe('REVOKED');
    // La famille d'à côté — un autre poste du même opérateur — est épargnée.
    expect((await repository.consumeRefreshToken(other, new Date())).status).toBe('CONSUMED');
  });

  it("révoque toutes les familles d'un compte", async () => {
    await createUser();
    const [a, b] = [await issue(randomUUID()), await issue(randomUUID())];

    await repository.revokeAllForUser(userId, new Date());

    expect((await repository.consumeRefreshToken(a, new Date())).status).toBe('REVOKED');
    expect((await repository.consumeRefreshToken(b, new Date())).status).toBe('REVOKED');
  });

  /** `onDelete: Cascade` : supprimer un compte ferme ses sessions, sans échouer. */
  it('disparaît avec le compte', async () => {
    const id = await createUser();
    const token = await issue(randomUUID());

    await db.user.delete({ where: { id } });

    expect(await db.refreshToken.findUnique({ where: { id: token } })).toBeNull();
  });
});
