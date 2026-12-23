// `GET /admin/health` — tableau de bord santé (TASKS.md 3.8 et 3.9).
//
// Deux points sont éprouvés ici et nulle part ailleurs :
//
//   - la route est **réservée**, contrairement au `/health` de la racine, qui dit
//     seulement que le service répond ;
//   - une base injoignable rend un rapport, pas une erreur 500. C'est
//     exactement ce que la supervision doit pouvoir afficher au moment où elle
//     sert.

import type { HealthReport } from '@sentinel/shared';
import request from 'supertest';
import type { Response } from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';

import { bodyOf, buildHarness, errorBody, CMD, NIA } from './helpers/build-app';
import type { Harness } from './helpers/build-app';
import {
  createFailingHealthRepository,
  createFakeHealthRepository,
} from './helpers/fake-repositories';
import { NOW } from './helpers/fixtures';

const reportOf = (response: Response): HealthReport => bodyOf(response);

let harness: Harness;

beforeEach(() => {
  harness = buildHarness({
    decoyHash: 'sans objet : aucun test de ce fichier ne se connecte',
    users: [],
  });
});

type Actor = 'ADMIN' | 'COMMANDANT' | 'OPERATEUR' | 'ANALYSTE' | 'TERMINAL';

async function get(actor: Actor, unitId: string): Promise<Response> {
  const token = await harness.tokenFor({ role: actor, unitId });

  return request(harness.app).get('/admin/health').set('Authorization', `Bearer ${token}`);
}

describe('accès', () => {
  it('refuse une requête sans jeton', async () => {
    const response = await request(harness.app).get('/admin/health');

    expect(response.status).toBe(401);
    expect(errorBody(response).code).toBe('UNAUTHENTICATED');
  });

  /**
   * PRD.md §1 : l'opérateur n'a « pas de config », et l'analyste a
   * « l'historique et les exports uniquement ». Le tableau de bord santé dit
   * combien de terminaux se taisent — une information sur l'état du dispositif,
   * pas sur la conduite d'une opération.
   */
  it("refuse l'opérateur et l'analyste", async () => {
    expect((await get('OPERATEUR', NIA)).status).toBe(403);
    expect((await get('ANALYSTE', CMD)).status).toBe(403);
  });

  it("ouvre la route au commandant et à l'administrateur", async () => {
    expect((await get('COMMANDANT', CMD)).status).toBe(200);
    expect((await get('ADMIN', CMD)).status).toBe(200);
  });

  /** `GET /health`, à la racine, reste ouvert : la supervision n'a pas de compte. */
  it('laisse la sonde publique répondre sans jeton', async () => {
    const response = await request(harness.app).get('/health');

    expect(response.status).toBe(200);
    expect(bodyOf<{ status: string }>(response).status).toBe('ok');
  });
});

describe('contenu du relevé', () => {
  it('rend les quatre indicateurs de PRD.md §2 F7', async () => {
    const report = reportOf(await get('ADMIN', CMD));

    expect(report.generatedAt).toBe(NOW);
    expect(report.database).toMatchObject({ reachable: true, sizeBytes: 134_217_728 });
    expect(report.database.estimatedPositions).toBe(1_234_567);
    expect(report.devices).toEqual({ total: 12, active: 9, silent: 3, revoked: 1 });
    expect(report.deadLetter).toMatchObject({ total: 7, last24h: 2 });
  });

  /** 300 trames sur cinq minutes : 60 par minute. */
  it('calcule le débit d’ingestion sur la fenêtre de mesure', async () => {
    const report = reportOf(await get('ADMIN', CMD));

    expect(report.ingestion.windowMs).toBe(5 * 60_000);
    expect(report.ingestion.positionsInWindow).toBe(300);
    expect(report.ingestion.positionsPerMinute).toBe(60);
  });

  /** « Silencieux » est le complément d'« actif » : les deux ne peuvent pas se contredire. */
  it('déduit les terminaux silencieux du total', async () => {
    harness = buildHarness({
      decoyHash: 'sans objet',
      users: [],
      systemHealth: createFakeHealthRepository({ devicesTotal: 20, devicesActive: 20 }),
    });

    expect(reportOf(await get('ADMIN', CMD)).devices.silent).toBe(0);
  });

  /**
   * Aucune donnée opérationnelle : ce sont des compteurs et des volumes. Un
   * tableau de bord qui laisserait filtrer une position deviendrait une porte
   * dérobée sur la flotte, ouverte au prétexte de la supervision.
   */
  it('ne rend ni position, ni indicatif, ni identifiant de véhicule', async () => {
    const serialized = JSON.stringify(reportOf(await get('ADMIN', CMD)));

    for (const forbidden of ['lat', 'lon', 'callSign', 'vehicleId', 'geom']) {
      expect(serialized).not.toContain(forbidden);
    }
  });
});

describe('base injoignable', () => {
  beforeEach(() => {
    harness = buildHarness({
      decoyHash: 'sans objet',
      users: [],
      systemHealth: createFailingHealthRepository(),
    });
  });

  /**
   * Le cas où le tableau de bord sert vraiment. Une 500 le rendrait illisible
   * au moment précis où l'on cherche à savoir ce qui ne va pas.
   */
  it('rend un rapport à zéro plutôt qu’une erreur', async () => {
    const response = await get('ADMIN', CMD);

    expect(response.status).toBe(200);
    expect(reportOf(response).database.reachable).toBe(false);
    expect(reportOf(response).devices).toEqual({ total: 0, active: 0, silent: 0, revoked: 0 });
    expect(reportOf(response).ingestion.positionsPerMinute).toBe(0);
  });

  it('reste réservé même en panne', async () => {
    expect((await get('OPERATEUR', NIA)).status).toBe(403);
  });
});
