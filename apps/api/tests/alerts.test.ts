// Alertes et règles (TASKS.md 3.7 et 3.9).
//
// Le module expose un cycle de vie et une configuration ; il ne déclenche rien —
// le moteur est la phase 5. Les cas ci-dessous portent donc sur ce que la phase 3
// promet réellement :
//
//   - **trois droits distincts** : l'opérateur acquitte, le commandant clôt,
//     l'administrateur seul configure les règles (PRD.md §1) ;
//   - **un commentaire obligatoire** à la clôture : une alerte close sans motif
//     est une alerte effacée ;
//   - **des paramètres validés par type** : `params` est un `jsonb`, c'est-à-dire
//     l'endroit du schéma où n'importe quoi peut entrer.

import { alertViewSchema, alertsPageSchema } from '@sentinel/shared';
import type { AlertRuleView, AlertView } from '@sentinel/shared';
import request from 'supertest';
import type { Response } from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';

import type { AuditRecord } from '../src/modules/audit/writer';
import { bodyOf, buildHarness, errorBody, CMD, NIA, TIL } from './helpers/build-app';
import type { Harness } from './helpers/build-app';
import { createFakeAlertsRepository } from './helpers/fake-repositories';
import type { FakeAlert, FakeAlertRule } from './helpers/fake-repositories';
import { NIAMEY_VEHICLE, NOW, TILLABERI_VEHICLE, UNKNOWN_ID } from './helpers/fixtures';

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

const alertsOf = (response: Response): { alerts: AlertView[]; nextCursor: string | null } =>
  bodyOf(response);
const alertOf = (response: Response): AlertView => bodyOf(response);
const rulesOf = (response: Response): { rules: AlertRuleView[] } => bodyOf(response);
const ruleOf = (response: Response): AlertRuleView => bodyOf(response);

const NIAMEY_ALERT = 'cafe0001-0001-4000-8000-000000000001';
const TILLABERI_ALERT = 'cafe0002-0002-4000-8000-000000000002';
const ACK_ALERT = 'cafe0003-0003-4000-8000-000000000003';
const RESOLVED_ALERT = 'cafe0004-0004-4000-8000-000000000004';

const GLOBAL_RULE = 'beef0001-0001-4000-8000-000000000001';
const NIAMEY_RULE = 'beef0002-0002-4000-8000-000000000002';
const TILLABERI_RULE = 'beef0003-0003-4000-8000-000000000003';

const ALERTS: FakeAlert[] = [
  {
    id: NIAMEY_ALERT,
    type: 'PERTE_COMM',
    vehicleId: NIAMEY_VEHICLE.id,
    severity: 'HAUTE',
    triggeredAt: '2026-08-12T09:50:00.000Z',
  },
  {
    id: TILLABERI_ALERT,
    type: 'BATTERIE_FAIBLE',
    vehicleId: TILLABERI_VEHICLE.id,
    severity: 'NORMALE',
    triggeredAt: '2026-08-12T09:40:00.000Z',
  },
  {
    id: ACK_ALERT,
    type: 'IMMOBILISATION',
    vehicleId: NIAMEY_VEHICLE.id,
    severity: 'BASSE',
    triggeredAt: '2026-08-12T09:30:00.000Z',
    status: 'ACQUITTEE',
  },
  {
    id: RESOLVED_ALERT,
    type: 'EXCES_VITESSE',
    vehicleId: NIAMEY_VEHICLE.id,
    severity: 'URGENTE',
    triggeredAt: '2026-08-12T09:20:00.000Z',
    status: 'RESOLUE',
  },
];

const RULES: FakeAlertRule[] = [
  { id: GLOBAL_RULE, type: 'PERTE_COMM', params: { minutes: 20 } },
  { id: NIAMEY_RULE, type: 'IMMOBILISATION', params: { minutes: 30 }, scopeUnitId: NIA },
  { id: TILLABERI_RULE, type: 'BATTERIE_FAIBLE', params: { thresholdPct: 20 }, scopeUnitId: TIL },
];

let harness: Harness;

beforeEach(() => {
  harness = buildHarness({
    decoyHash: 'sans objet : aucun test de ce fichier ne se connecte',
    users: [],
    alerts: createFakeAlertsRepository(ALERTS, RULES),
  });
});

type Actor = 'ADMIN' | 'COMMANDANT' | 'OPERATEUR' | 'ANALYSTE' | 'TERMINAL';

async function auth(actor: Actor, unitId: string): Promise<string> {
  return `Bearer ${await harness.tokenFor({ role: actor, unitId })}`;
}

const records = (): AuditRecord[] => harness.audit.mock.calls.map(([record]) => record);

describe('GET /alerts', () => {
  it('refuse une requête sans jeton', async () => {
    expect((await request(harness.app).get('/alerts')).status).toBe(401);
  });

  it('refuse un compte machine', async () => {
    const response = await request(harness.app)
      .get('/alerts')
      .set('Authorization', await auth('TERMINAL', NIA));

    expect(response.status).toBe(403);
  });

  /**
   * L'`ANALYSTE` lit les alertes : ce sont des données de la mission qu'il
   * analyse, et les lui retirer ne protégerait rien.
   */
  it("ouvre la lecture à l'analyste", async () => {
    const response = await request(harness.app)
      .get('/alerts')
      .set('Authorization', await auth('ANALYSTE', CMD));

    expect(response.status).toBe(200);
  });

  it('rend une réponse conforme au schéma que la console applique', async () => {
    /*
     * Le contrat vu du poste (TASKS.md 7.8).
     *
     * `apps/web` valide cette réponse par `alertsPageSchema` avant d'afficher
     * quoi que ce soit : une réponse au bon statut mais à la mauvaise forme y
     * devient une erreur, pas une console silencieusement vide. C'est le seul
     * endroit où les deux côtés de la frontière se rencontrent.
     */
    const response = await request(harness.app)
      .get('/alerts')
      .set('Authorization', await auth('COMMANDANT', CMD));

    expect(alertsPageSchema.safeParse(bodyOf(response)).success).toBe(true);
  });

  it('ne rend à Niamey que les alertes de ses véhicules', async () => {
    const response = await request(harness.app)
      .get('/alerts')
      .set('Authorization', await auth('OPERATEUR', NIA));

    const ids = alertsOf(response).alerts.map((alert) => alert.id);

    expect(ids).toContain(NIAMEY_ALERT);
    expect(ids).not.toContain(TILLABERI_ALERT);
  });

  it('rend les plus récentes en premier', async () => {
    const response = await request(harness.app)
      .get('/alerts')
      .set('Authorization', await auth('ADMIN', CMD));

    const times = alertsOf(response).alerts.map((alert) => alert.triggeredAt);
    expect([...times]).toEqual([...times].sort().reverse());
  });

  it('filtre par état, sévérité et type', async () => {
    const token = await auth('ADMIN', CMD);

    const active = await request(harness.app)
      .get('/alerts?status=ACTIVE')
      .set('Authorization', token);
    const urgent = await request(harness.app)
      .get('/alerts?severity=URGENTE')
      .set('Authorization', token);
    const byType = await request(harness.app)
      .get('/alerts?type=PERTE_COMM')
      .set('Authorization', token);

    expect(
      alertsOf(active)
        .alerts.map((alert) => alert.id)
        .sort(),
    ).toEqual([NIAMEY_ALERT, TILLABERI_ALERT].sort());
    expect(alertsOf(urgent).alerts.map((alert) => alert.id)).toEqual([RESOLVED_ALERT]);
    expect(alertsOf(byType).alerts.map((alert) => alert.id)).toEqual([NIAMEY_ALERT]);
  });

  it("rend 404 quand le filtre vise un véhicule d'une autre unité", async () => {
    const response = await request(harness.app)
      .get(`/alerts?vehicleId=${TILLABERI_VEHICLE.id}`)
      .set('Authorization', await auth('OPERATEUR', NIA));

    expect(response.status).toBe(404);
  });

  it('refuse un état inconnu, une limite hors bornes, un champ inconnu', async () => {
    const token = await auth('ADMIN', CMD);

    expect(
      (await request(harness.app).get('/alerts?status=OUVERTE').set('Authorization', token)).status,
    ).toBe(422);
    expect(
      (await request(harness.app).get('/alerts?limit=0').set('Authorization', token)).status,
    ).toBe(422);
    expect(
      (await request(harness.app).get('/alerts?niveau=3').set('Authorization', token)).status,
    ).toBe(422);
  });

  it("rend 404 sur une alerte d'une autre unité, comme sur une inexistante", async () => {
    const foreign = await request(harness.app)
      .get(`/alerts/${TILLABERI_ALERT}`)
      .set('Authorization', await auth('OPERATEUR', NIA));
    const unknown = await request(harness.app)
      .get(`/alerts/${UNKNOWN_ID}`)
      .set('Authorization', await auth('OPERATEUR', NIA));

    expect(foreign.status).toBe(404);
    expect(errorBody(foreign)).toEqual(errorBody(unknown));
  });
});

describe('POST /alerts/:id/ack', () => {
  const ack = async (id: string, actor: Actor = 'OPERATEUR', unitId = NIA): Promise<Response> =>
    request(harness.app)
      .post(`/alerts/${id}/ack`)
      .set('Authorization', await auth(actor, unitId));

  it('refuse une requête sans jeton', async () => {
    expect((await request(harness.app).post(`/alerts/${NIAMEY_ALERT}/ack`)).status).toBe(401);
  });

  /** PRD.md §1 : l'analyste ne fait pas de conduite d'opération. */
  it("refuse l'analyste", async () => {
    expect((await ack(NIAMEY_ALERT, 'ANALYSTE', CMD)).status).toBe(403);
  });

  it("accepte l'opérateur, à qui le PRD confie l'acquittement", async () => {
    const response = await ack(NIAMEY_ALERT);

    expect(response.status).toBe(200);
    expect(alertOf(response)).toMatchObject({ status: 'ACQUITTEE', ackAt: NOW });
    expect(alertOf(response).ackById).not.toBeNull();
    // L'alerte rendue est relue par le poste avec le même schéma que la liste :
    // c'est elle qu'il range dans son cache, et c'est elle qui fait disparaître
    // le bandeau.
    expect(alertViewSchema.safeParse(bodyOf(response)).success).toBe(true);
  });

  /**
   * Deux opérateurs cliquent pendant un incident : le second ne doit pas voir
   * d'échec, mais l'acquittement reste attribué au premier.
   */
  it('rend l’état actuel quand l’alerte est déjà acquittée', async () => {
    const first = await ack(NIAMEY_ALERT);
    const second = await ack(NIAMEY_ALERT);

    expect(second.status).toBe(200);
    expect(alertOf(second).ackAt).toBe(alertOf(first).ackAt);
  });

  it("rend 404 sur une alerte d'une autre unité", async () => {
    expect((await ack(TILLABERI_ALERT)).status).toBe(404);
  });

  it("refuse un identifiant qui n'est pas un UUID", async () => {
    expect((await ack('alerte-1')).status).toBe(422);
  });
});

describe('POST /alerts/:id/resolve', () => {
  const resolve = async (
    id: string,
    body: object,
    actor: Actor = 'COMMANDANT',
    unitId = CMD,
  ): Promise<Response> =>
    request(harness.app)
      .post(`/alerts/${id}/resolve`)
      .set('Authorization', await auth(actor, unitId))
      .send(body);

  it('refuse une requête sans jeton', async () => {
    expect(
      (
        await request(harness.app)
          .post(`/alerts/${NIAMEY_ALERT}/resolve`)
          .send({ resolution: 'ok' })
      ).status,
    ).toBe(401);
  });

  /** PRD.md §1 : l'opérateur acquitte, le commandant clôt. */
  it("refuse l'opérateur, accepte le commandant", async () => {
    const refused = await resolve(
      NIAMEY_ALERT,
      { resolution: 'Véhicule retrouvé' },
      'OPERATEUR',
      NIA,
    );
    const accepted = await resolve(NIAMEY_ALERT, { resolution: 'Véhicule retrouvé' });

    expect(refused.status).toBe(403);
    expect(accepted.status).toBe(200);
    expect(alertOf(accepted)).toMatchObject({
      status: 'RESOLUE',
      resolvedAt: NOW,
      resolution: 'Véhicule retrouvé',
    });
  });

  /** Clore une alerte sans dire ce qui a été fait revient à la faire disparaître. */
  it('exige un commentaire de résolution', async () => {
    expect((await resolve(NIAMEY_ALERT, {})).status).toBe(422);
    expect((await resolve(NIAMEY_ALERT, { resolution: '   ' })).status).toBe(422);
  });

  it('clôt une alerte déjà acquittée sans exiger de repasser par l’acquittement', async () => {
    const response = await resolve(ACK_ALERT, { resolution: 'Reprise de route' });

    expect(response.status).toBe(200);
    expect(alertOf(response).status).toBe('RESOLUE');
  });

  /** Écraser une résolution effacerait ce que le premier opérateur a constaté. */
  it("n'écrase pas la résolution d'une alerte déjà close", async () => {
    const first = await resolve(NIAMEY_ALERT, { resolution: 'Premier constat' });
    const second = await resolve(NIAMEY_ALERT, { resolution: 'Second constat' });

    expect(second.status).toBe(200);
    expect(alertOf(second).resolution).toBe('Premier constat');
    expect(alertOf(second).resolvedAt).toBe(alertOf(first).resolvedAt);
  });

  it("rend 404 sur une alerte d'une autre unité", async () => {
    expect((await resolve(TILLABERI_ALERT, { resolution: 'x' }, 'COMMANDANT', NIA)).status).toBe(
      404,
    );
  });
});

describe('GET /alert-rules', () => {
  it('refuse une requête sans jeton', async () => {
    expect((await request(harness.app).get('/alert-rules')).status).toBe(401);
  });

  /** L'analyste n'a pas la ressource `alertRule` : la configuration ne le regarde pas. */
  it("refuse l'analyste", async () => {
    const response = await request(harness.app)
      .get('/alert-rules')
      .set('Authorization', await auth('ANALYSTE', CMD));

    expect(response.status).toBe(403);
  });

  it("laisse l'opérateur consulter la configuration sans pouvoir la changer", async () => {
    const read = await request(harness.app)
      .get('/alert-rules')
      .set('Authorization', await auth('OPERATEUR', NIA));

    const write = await request(harness.app)
      .post('/alert-rules')
      .set('Authorization', await auth('OPERATEUR', NIA))
      .send({ type: 'PERTE_COMM', params: { minutes: 10 } });

    expect(read.status).toBe(200);
    expect(write.status).toBe(403);
  });

  it('montre les règles globales à toutes les unités', async () => {
    const response = await request(harness.app)
      .get('/alert-rules')
      .set('Authorization', await auth('OPERATEUR', TIL));

    const ids = rulesOf(response).rules.map((rule) => rule.id);

    expect(ids).toContain(GLOBAL_RULE);
    expect(ids).toContain(TILLABERI_RULE);
    expect(ids).not.toContain(NIAMEY_RULE);
  });

  it('filtre par type', async () => {
    const response = await request(harness.app)
      .get('/alert-rules?type=PERTE_COMM')
      .set('Authorization', await auth('ADMIN', CMD));

    expect(rulesOf(response).rules.map((rule) => rule.id)).toEqual([GLOBAL_RULE]);
  });
});

describe('POST /alert-rules', () => {
  const post = async (body: object, actor: Actor = 'ADMIN', unitId = CMD): Promise<Response> =>
    request(harness.app)
      .post('/alert-rules')
      .set('Authorization', await auth(actor, unitId))
      .send(body);

  /**
   * PRD.md §1 : le commandant crée des zones, pas des règles. Modifier un seuil
   * change le comportement de tout le système, pas la conduite d'une opération.
   */
  it("refuse le commandant, accepte l'administrateur", async () => {
    const refused = await post({ type: 'PERTE_COMM', params: { minutes: 15 } }, 'COMMANDANT', CMD);
    const accepted = await post({ type: 'PERTE_COMM', params: { minutes: 15 } });

    expect(refused.status).toBe(403);
    expect(accepted.status).toBe(201);
    expect(ruleOf(accepted)).toMatchObject({ type: 'PERTE_COMM', isEnabled: true });
  });

  it('applique les valeurs par défaut du PRD quand les paramètres sont omis', async () => {
    const response = await post({ type: 'IMMOBILISATION', params: {} });

    expect(response.status).toBe(201);
    expect(ruleOf(response).params).toEqual({ minutes: 30 });
  });

  /**
   * Le contrôle qui fait tout l'intérêt de la validation par type : un seuil de
   * batterie rangé sous `minutes` serait accepté par la colonne `jsonb`, ignoré
   * par le moteur, et la règle ne se déclencherait jamais.
   */
  it('refuse des paramètres qui ne sont pas ceux du type', async () => {
    expect((await post({ type: 'BATTERIE_FAIBLE', params: { minutes: 30 } })).status).toBe(422);
    expect((await post({ type: 'PERTE_COMM', params: { thresholdPct: 20 } })).status).toBe(422);
  });

  it('refuse un type inconnu et des valeurs hors bornes', async () => {
    expect((await post({ type: 'PANNE_MOTEUR', params: {} })).status).toBe(422);
    expect((await post({ type: 'PERTE_COMM', params: { minutes: 0 } })).status).toBe(422);
    expect((await post({ type: 'BATTERIE_FAIBLE', params: { thresholdPct: 200 } })).status).toBe(
      422,
    );
  });

  /** Un véhicule appartient déjà à une unité : les deux portées ensemble n'ont pas de sens. */
  it('refuse une règle portant à la fois sur une unité et sur un véhicule', async () => {
    const response = await post({
      type: 'PERTE_COMM',
      params: { minutes: 15 },
      scopeUnitId: NIA,
      scopeVehicleId: NIAMEY_VEHICLE.id,
    });

    expect(response.status).toBe(422);
  });

  it('accepte une portée par unité ou par véhicule', async () => {
    const byUnit = await post({ type: 'PERTE_COMM', params: { minutes: 15 }, scopeUnitId: NIA });
    const byVehicle = await post({
      type: 'PERTE_COMM',
      params: { minutes: 15 },
      scopeVehicleId: NIAMEY_VEHICLE.id,
    });

    expect(ruleOf(byUnit).scopeUnitId).toBe(NIA);
    expect(ruleOf(byVehicle).scopeVehicleId).toBe(NIAMEY_VEHICLE.id);
  });
});

describe('PATCH /alert-rules/:id', () => {
  const patch = async (id: string, body: object, actor: Actor = 'ADMIN'): Promise<Response> =>
    request(harness.app)
      .patch(`/alert-rules/${id}`)
      .set('Authorization', await auth(actor, CMD))
      .send(body);

  it('refuse le commandant', async () => {
    expect((await patch(GLOBAL_RULE, { isEnabled: false }, 'COMMANDANT')).status).toBe(403);
  });

  it('modifie les paramètres et l’activation', async () => {
    const response = await patch(GLOBAL_RULE, { params: { minutes: 45 }, isEnabled: false });

    expect(response.status).toBe(200);
    expect(ruleOf(response)).toMatchObject({ params: { minutes: 45 }, isEnabled: false });
  });

  /**
   * Les paramètres sont validés contre le type **de la règle enregistrée** : il
   * ne vient pas du corps, précisément pour qu'on ne puisse pas le changer en
   * passant.
   */
  it('refuse des paramètres étrangers au type de la règle', async () => {
    expect((await patch(GLOBAL_RULE, { params: { thresholdPct: 10 } })).status).toBe(422);
  });

  it('refuse un changement de type', async () => {
    expect((await patch(GLOBAL_RULE, { type: 'BATTERIE_FAIBLE' })).status).toBe(422);
  });

  it('refuse une modification vide', async () => {
    expect((await patch(GLOBAL_RULE, {})).status).toBe(422);
  });

  it('rend 404 sur une règle inexistante', async () => {
    expect((await patch(UNKNOWN_ID, { isEnabled: false })).status).toBe(404);
  });
});

describe('DELETE /alert-rules/:id', () => {
  it("refuse le commandant, accepte l'administrateur", async () => {
    const refused = await request(harness.app)
      .delete(`/alert-rules/${GLOBAL_RULE}`)
      .set('Authorization', await auth('COMMANDANT', CMD));

    const accepted = await request(harness.app)
      .delete(`/alert-rules/${GLOBAL_RULE}`)
      .set('Authorization', await auth('ADMIN', CMD));

    expect(refused.status).toBe(403);
    expect(accepted.status).toBe(204);
  });

  it('rend 404 sur une règle inexistante', async () => {
    const response = await request(harness.app)
      .delete(`/alert-rules/${UNKNOWN_ID}`)
      .set('Authorization', await auth('ADMIN', CMD));

    expect(response.status).toBe(404);
  });
});

describe('journal d’audit (SECURITY.md §6)', () => {
  it('consigne la création d’une règle', async () => {
    const created = await request(harness.app)
      .post('/alert-rules')
      .set('Authorization', await auth('ADMIN', CMD))
      .send({ type: 'PERTE_COMM', params: { minutes: 15 } });
    await settle();

    expect(records()[0]).toMatchObject({
      action: 'RULE_UPDATE',
      targetType: 'alertRule',
      targetId: ruleOf(created).id,
      metadata: { operation: 'creation', type: 'PERTE_COMM' },
    });
  });

  it('consigne une modification et une suppression', async () => {
    await request(harness.app)
      .patch(`/alert-rules/${GLOBAL_RULE}`)
      .set('Authorization', await auth('ADMIN', CMD))
      .send({ isEnabled: false });

    await request(harness.app)
      .delete(`/alert-rules/${NIAMEY_RULE}`)
      .set('Authorization', await auth('ADMIN', CMD));

    await settle();

    expect(records().map((record) => record.metadata)).toEqual([
      { operation: 'modification', type: 'PERTE_COMM', fields: ['isEnabled'] },
      { operation: 'suppression', type: 'IMMOBILISATION' },
    ]);
  });

  /**
   * Acquitter et clore ne figurent pas parmi les événements de SECURITY.md §6 :
   * ce sont des actes de conduite, tracés par les colonnes `ack_by` et
   * `resolved_at` de l'alerte elle-même, qui disent déjà qui et quand.
   */
  it('ne consigne ni acquittement ni clôture', async () => {
    await request(harness.app)
      .post(`/alerts/${NIAMEY_ALERT}/ack`)
      .set('Authorization', await auth('OPERATEUR', NIA));

    await request(harness.app)
      .post(`/alerts/${NIAMEY_ALERT}/resolve`)
      .set('Authorization', await auth('COMMANDANT', CMD))
      .send({ resolution: 'Fin d’incident' });

    await settle();

    expect(records()).toEqual([]);
  });

  it("n'écrit rien quand l'écriture d'une règle est refusée", async () => {
    await request(harness.app)
      .post('/alert-rules')
      .set('Authorization', await auth('COMMANDANT', CMD))
      .send({ type: 'PERTE_COMM', params: { minutes: 15 } });

    await request(harness.app)
      .post('/alert-rules')
      .set('Authorization', await auth('ADMIN', CMD))
      .send({ type: 'PERTE_COMM', params: { minutes: 0 } });

    await settle();

    expect(records()).toEqual([]);
  });
});
