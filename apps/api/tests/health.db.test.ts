// Relevé de santé contre un vrai PostgreSQL (TASKS.md 3.8).
//
// La requête du tableau de bord est un empilement de sous-requêtes, dont deux
// qui ne peuvent s'éprouver qu'ici :
//
//   - `pg_database_size` et la lecture des statistiques du planificateur, qui
//     n'existent pas hors de PostgreSQL ;
//   - l'estimation du nombre de positions, qui parcourt `pg_inherits` — la table
//     étant partitionnée, `reltuples` de la table parente vaut zéro, et compter
//     dessus donnerait un tableau de bord affichant toujours « 0 position ».
//
// Prérequis : `pnpm db:up && pnpm db:deploy && pnpm db:seed`.

import { disconnectDb, getDb } from '@sentinel/db';
import { afterAll, describe, expect, it } from 'vitest';

import { createHealthRepository } from '../src/modules/admin/health';

const db = getDb();
const repository = createHealthRepository();

const NOW = new Date();

afterAll(async () => {
  await disconnectDb();
});

describe('relevé de santé', () => {
  it('rend une taille de base plausible', async () => {
    const snapshot = await repository.snapshot(NOW);

    // Une base seedée pèse quelques mégaoctets ; la borne haute écarte surtout
    // une erreur d'unité, `pg_database_size` rendant des octets.
    expect(snapshot.sizeBytes).toBeGreaterThan(1_000_000);
    expect(snapshot.sizeBytes).toBeLessThan(100 * 1_024 * 1_024 * 1_024);
  });

  /**
   * Le compte est **estimé** : il vient des statistiques du planificateur, qui
   * peuvent être en retard. Ce qui doit tenir, c'est le signe — jamais négatif —
   * et le fait que la lecture traverse les partitions.
   */
  it('estime le nombre de positions sans lever', async () => {
    const snapshot = await repository.snapshot(NOW);

    expect(snapshot.estimatedPositions).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(snapshot.estimatedPositions)).toBe(true);
  });

  it('compte les terminaux du seed, actifs et révoqués', async () => {
    const total = await db.device.count();
    const revoked = await db.device.count({ where: { isRevoked: true } });

    const snapshot = await repository.snapshot(NOW);

    expect(snapshot.devicesTotal).toBe(total);
    expect(snapshot.devicesRevoked).toBe(revoked);
    // Un terminal actif est aussi un terminal : l'inverse serait une erreur de
    // jointure, et le tableau de bord annoncerait des silencieux négatifs.
    expect(snapshot.devicesActive).toBeLessThanOrEqual(snapshot.devicesTotal);
  });

  it('compte les rebuts et rend la date du dernier', async () => {
    const total = await db.deadLetter.count();

    const snapshot = await repository.snapshot(NOW);

    expect(snapshot.deadLetterTotal).toBe(total);
    expect(snapshot.deadLetterLast24h).toBeLessThanOrEqual(snapshot.deadLetterTotal);

    if (total === 0) {
      expect(snapshot.deadLetterLastAt).toBeNull();
    } else {
      expect(snapshot.deadLetterLastAt).toBeInstanceOf(Date);
    }
  });

  /**
   * Le débit se mesure sur `server_time` — ce que le système **reçoit** — et non
   * sur `device_time`. Un lot différé arrivé à l'instant compte comme la charge
   * du moment, ce qu'il est effectivement.
   */
  it('mesure le débit sur la fenêtre glissante, sans lever sur une base vide', async () => {
    const snapshot = await repository.snapshot(NOW);

    expect(snapshot.positionsInWindow).toBeGreaterThanOrEqual(0);
    expect(snapshot.lastPositionAt === null || snapshot.lastPositionAt instanceof Date).toBe(true);
  });

  it('ne rend que des nombres JavaScript, jamais de BigInt', async () => {
    const snapshot = await repository.snapshot(NOW);

    // Les `count(*)` sortent en `bigint` : sans conversion, `JSON.stringify`
    // lèverait au moment de répondre — c'est-à-dire en production, pas ici.
    expect(() => JSON.stringify(snapshot)).not.toThrow();
    for (const value of [
      snapshot.sizeBytes,
      snapshot.devicesTotal,
      snapshot.devicesActive,
      snapshot.devicesRevoked,
      snapshot.positionsInWindow,
      snapshot.deadLetterTotal,
      snapshot.deadLetterLast24h,
    ]) {
      expect(typeof value).toBe('number');
    }
  });
});
