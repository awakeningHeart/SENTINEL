// Journal d'audit contre un vrai PostgreSQL (TASKS.md 2.6, SECURITY.md §6).
//
// « Append-only : aucune route UPDATE ni DELETE, révocation du droit au niveau
// SQL. » C'est une promesse sur la **base**, pas sur la discipline des
// contrôleurs : elle ne peut se vérifier qu'en essayant réellement de modifier
// la table. Ce fichier essaie, par tous les chemins disponibles — le client
// Prisma et le SQL brut.
//
// Conséquence directe et assumée : ces tests ne nettoient pas ce qu'ils
// écrivent. Ils ne le peuvent pas. Chaque cas se repère donc à un marqueur
// unique déposé dans `metadata`.
//
// Prérequis : `pnpm db:up && pnpm db:deploy && pnpm db:seed`.

import { randomUUID } from 'node:crypto';

import { disconnectDb, getDb } from '@sentinel/db';
import { hashSecret } from '@sentinel/shared/crypto';
import request from 'supertest';
import type { Response as SupertestResponse } from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { AuditEntry } from '@sentinel/shared';

import { createAuditWriter } from '../src/modules/audit/writer';
import { authBody, bodyOf, buildHarness, CMD, NIA } from './helpers/build-app';
import type { Harness } from './helpers/build-app';

const db = getDb();
const write = createAuditWriter();

const PASSWORD = 'Zephyr-4291-Dune';

/** Marqueur propre à cette exécution : les traces précédentes restent en base. */
const RUN = randomUUID();

/** Forme rendue par `GET /admin/audit`. */
type AuditListBody = { entries: AuditEntry[]; nextCursor: string | null };

const listOf = (response: SupertestResponse): AuditListBody => bodyOf(response);

let harness: Harness;

beforeAll(async () => {
  const passwordHash = await hashSecret(PASSWORD);

  harness = buildHarness({
    decoyHash: await hashSecret('leurre'),
    // Le vrai écrivain : ce fichier vérifie ce qui atterrit dans `audit_log`,
    // pas ce que l'application croit y écrire.
    audit: write,
    users: [
      { username: 'admin', passwordHash, role: 'ADMIN', unitId: CMD },
      { username: 'operateur.niamey', passwordHash, role: 'OPERATEUR', unitId: NIA },
    ],
  });
}, 30_000);

afterAll(async () => {
  await disconnectDb();
});

async function tokenFor(username: string): Promise<string> {
  const response = await request(harness.app)
    .post('/auth/login')
    .send({ username, password: PASSWORD });

  return authBody(response).accessToken;
}

/** Dernière trace portant ce marqueur. */
async function findByMarker(marker: string) {
  return db.auditLog.findFirst({
    where: { metadata: { path: ['marqueur'], equals: marker } },
    orderBy: { id: 'desc' },
  });
}

/**
 * Attend qu'une condition se réalise, ou renonce.
 *
 * L'écriture d'audit est délibérément détachée de la réponse — `res.on(finish)`
 * puis un appel non attendu (`void write(...)`) : la latence perçue par
 * l'opérateur ne dépend pas de la base. Un test ne peut donc pas se contenter
 * de quelques tours de boucle d'événements, il doit laisser l'aller-retour SQL
 * se terminer. Cette attente est la contrepartie assumée de ce choix.
 */
async function waitFor(
  condition: () => Promise<boolean>,
  { timeoutMs = 2_000, stepMs = 25 } = {},
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (await condition()) return true;
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }

  return false;
}

describe('écriture', () => {
  it('enregistre une action avec son auteur et son adresse', async () => {
    const marker = `${RUN}-ecriture`;
    const actorId = (await db.user.findFirstOrThrow({ select: { id: true } })).id;

    await write({
      action: 'EXPORT_HISTORY',
      actorId,
      targetType: 'vehicle',
      targetId: 'NIA-01',
      ip: '10.0.0.12',
      metadata: { marqueur: marker, format: 'geojson' },
    });

    const row = await findByMarker(marker);

    expect(row).not.toBeNull();
    expect(row).toMatchObject({
      action: 'EXPORT_HISTORY',
      actorId,
      targetType: 'vehicle',
      targetId: 'NIA-01',
      ip: '10.0.0.12',
    });
  });

  it('accepte une trace sans auteur — un échec sur compte inconnu', async () => {
    const marker = `${RUN}-anonyme`;

    await write({
      action: 'LOGIN_FAILED',
      ip: '10.0.0.99',
      metadata: { marqueur: marker, reason: 'UNKNOWN_ACCOUNT' },
    });

    const row = await findByMarker(marker);

    expect(row?.actorId).toBeNull();
  });

  /**
   * SECURITY.md §6 : « le journal doit survivre à la disparition d'un compte ».
   * `actorId` n'est volontairement pas une clé étrangère — une contrainte
   * référentielle donnerait à la table des utilisateurs un droit de veto sur
   * une trace d'audit.
   */
  it("conserve la trace d'un compte supprimé depuis", async () => {
    const marker = `${RUN}-orphelin`;
    const unit = await db.unit.findFirstOrThrow({ select: { id: true } });

    const user = await db.user.create({
      data: {
        username: `test.ephemere.${RUN.slice(0, 8)}`,
        passwordHash: 'sans-importance',
        fullName: 'Compte éphémère',
        role: 'OPERATEUR',
        unitId: unit.id,
      },
      select: { id: true },
    });

    await write({ action: 'LOGIN', actorId: user.id, metadata: { marqueur: marker } });
    await db.user.delete({ where: { id: user.id } });

    const row = await findByMarker(marker);

    expect(row?.actorId).toBe(user.id);
  });
});

describe('inaltérabilité (SECURITY.md §6)', () => {
  let targetId: bigint;

  beforeAll(async () => {
    await write({ action: 'LOGIN', metadata: { marqueur: `${RUN}-cible` } });
    const row = await findByMarker(`${RUN}-cible`);
    if (!row) throw new Error('trace de référence absente');
    targetId = row.id;
  });

  it('refuse une modification par le client Prisma', async () => {
    await expect(
      db.auditLog.update({ where: { id: targetId }, data: { action: 'RIEN' } }),
    ).rejects.toThrow(/append-only/i);
  });

  it('refuse une suppression par le client Prisma', async () => {
    await expect(db.auditLog.delete({ where: { id: targetId } })).rejects.toThrow(/append-only/i);
  });

  // Le chemin qu'un contrôleur négligent emprunterait le plus facilement.
  it('refuse un deleteMany, même sans condition', async () => {
    await expect(db.auditLog.deleteMany({})).rejects.toThrow(/append-only/i);
  });

  // Le client Prisma n'est pas le seul chemin : une partie des requêtes du
  // projet est écrite en SQL brut.
  it('refuse un UPDATE en SQL brut', async () => {
    await expect(
      db.$executeRawUnsafe(`UPDATE audit_log SET action = 'RIEN' WHERE id = ${targetId}`),
    ).rejects.toThrow(/append-only/i);
  });

  it('refuse un DELETE en SQL brut', async () => {
    await expect(
      db.$executeRawUnsafe(`DELETE FROM audit_log WHERE id = ${targetId}`),
    ).rejects.toThrow(/append-only/i);
  });

  /** La façon la plus rapide d'effacer un journal sans écrire un seul DELETE. */
  it('refuse un TRUNCATE', async () => {
    await expect(db.$executeRawUnsafe('TRUNCATE audit_log')).rejects.toThrow(/append-only/i);
  });

  it('laisse la trace intacte après toutes ces tentatives', async () => {
    const row = await db.auditLog.findUnique({ where: { id: targetId } });

    expect(row?.action).toBe('LOGIN');
  });
});

describe('GET /admin/audit', () => {
  it("n'est ouvert qu'à l'administrateur", async () => {
    const response = await request(harness.app)
      .get('/admin/audit')
      .set('Authorization', `Bearer ${await tokenFor('operateur.niamey')}`);

    expect(response.status).toBe(403);
  });

  it('rend les traces les plus récentes en premier', async () => {
    const response = await request(harness.app)
      .get('/admin/audit?limit=10')
      .set('Authorization', `Bearer ${await tokenFor('admin')}`);

    expect(response.status).toBe(200);
    expect(listOf(response).entries.length).toBeGreaterThan(0);

    const dates = listOf(response).entries.map((entry: { createdAt: string }) => entry.createdAt);
    expect([...dates]).toEqual([...dates].sort().reverse());
  });

  /**
   * `id` est un `bigint` en base. Rendu tel quel, `JSON.stringify` lèverait —
   * la route serait en 500 dès la première ligne du journal.
   */
  it('rend les identifiants en chaîne, pas en BigInt', async () => {
    const response = await request(harness.app)
      .get('/admin/audit?limit=1')
      .set('Authorization', `Bearer ${await tokenFor('admin')}`);

    expect(typeof listOf(response).entries[0]?.id).toBe('string');
  });

  it('filtre par action', async () => {
    const response = await request(harness.app)
      .get('/admin/audit?action=LOGIN&limit=20')
      .set('Authorization', `Bearer ${await tokenFor('admin')}`);

    expect(listOf(response).entries.length).toBeGreaterThan(0);
    for (const entry of listOf(response).entries) {
      expect(entry.action).toBe('LOGIN');
    }
  });

  it('refuse un filtre hors du vocabulaire', async () => {
    const response = await request(harness.app)
      .get('/admin/audit?action=CE_QUE_JE_VEUX')
      .set('Authorization', `Bearer ${await tokenFor('admin')}`);

    expect(response.status).toBe(422);
  });

  it('refuse une fenêtre temporelle inversée', async () => {
    const response = await request(harness.app)
      .get('/admin/audit?from=2026-08-12T10:00:00Z&to=2026-08-11T10:00:00Z')
      .set('Authorization', `Bearer ${await tokenFor('admin')}`);

    expect(response.status).toBe(422);
  });

  it('pagine par curseur, sans répéter ni sauter de ligne', async () => {
    const token = await tokenFor('admin');

    const first = await request(harness.app)
      .get('/admin/audit?limit=3')
      .set('Authorization', `Bearer ${token}`);

    expect(listOf(first).nextCursor).not.toBeNull();

    const second = await request(harness.app)
      .get(`/admin/audit?limit=3&before=${listOf(first).nextCursor}`)
      .set('Authorization', `Bearer ${token}`);

    const firstIds = listOf(first).entries.map((entry: { id: string }) => entry.id);
    const secondIds = listOf(second).entries.map((entry: { id: string }) => entry.id);

    expect(firstIds.filter((id: string) => secondIds.includes(id))).toEqual([]);
  });

  /**
   * Aller lire les traces en laisse une : après un incident, savoir qui a
   * consulté quoi fait partie de ce qu'on cherche à établir.
   */
  it('journalise sa propre consultation', async () => {
    const before = await db.auditLog.count({ where: { action: 'AUDIT_VIEW' } });

    await request(harness.app)
      .get('/admin/audit?limit=1')
      .set('Authorization', `Bearer ${await tokenFor('admin')}`);

    const written = await waitFor(
      async () => (await db.auditLog.count({ where: { action: 'AUDIT_VIEW' } })) > before,
    );

    expect(written).toBe(true);
  });

  it('ne journalise pas une consultation refusée', async () => {
    const before = await db.auditLog.count({ where: { action: 'AUDIT_VIEW' } });

    await request(harness.app)
      .get('/admin/audit')
      .set('Authorization', `Bearer ${await tokenFor('operateur.niamey')}`);

    // Attente symétrique de la précédente : sans elle, ce test constaterait
    // seulement que l'écriture n'a pas encore eu lieu, ce qui ne prouve rien.
    const written = await waitFor(
      async () => (await db.auditLog.count({ where: { action: 'AUDIT_VIEW' } })) > before,
      { timeoutMs: 500 },
    );

    // Un export refusé n'est pas un export : le consigner comme tel rendrait
    // le journal inutilisable pour établir qui a réellement lu quoi.
    expect(written).toBe(false);
  });
});
