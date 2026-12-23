// Diffusion des alertes sur Socket.IO (TASKS.md 5.6).
//
// Sur de vrais sockets, comme le reste de la phase 4 : ce qui est vérifié n'est
// pas qu'une fonction a été appelée, mais qu'un client abonné reçoit l'alerte —
// et qu'un client d'une autre unité ne la reçoit pas. Le cloisonnement des
// alertes n'a rien d'automatique : c'est le choix des rooms, dans
// `alert-publisher.ts`, qui le tient (TASKS.md 2.7).

import { afterEach, describe, expect, it } from 'vitest';
import type { AlertEvent, AlertStatusEvent } from '@sentinel/shared';

import { createAlertPublisher } from '../src/realtime/alert-publisher';
import type { AlertRow } from '../src/modules/alerts/repository';
import { buildRealtimeHarness, expectSilence, waitFor } from './helpers/realtime-harness';
import type { RealtimeHarness } from './helpers/realtime-harness';
import { CMD, NIA, TIL } from './helpers/units';

const VEHICLE = '11111111-1111-4111-8111-111111111111';
const AT = new Date('2026-08-17T12:00:00.000Z');

let harness: RealtimeHarness;

afterEach(async () => {
  await harness.close();
});

function alert(overrides: Partial<AlertRow> = {}): AlertRow {
  return {
    id: '55555555-5555-4555-8555-555555555555',
    type: 'ENTREE_ZONE_INTERDITE',
    vehicleId: VEHICLE,
    severity: 'URGENTE',
    status: 'ACTIVE',
    triggeredAt: AT,
    context: { callSign: 'NIA-01', geofenceName: 'Berge du fleuve', depthInsideM: 450 },
    ackById: null,
    ackAt: null,
    resolvedAt: null,
    resolution: null,
    ...overrides,
  };
}

describe('alert:new', () => {
  it("porte l'alerte complète, telle que GET /alerts la rendrait", async () => {
    harness = await buildRealtimeHarness();
    const publisher = createAlertPublisher({ now: () => AT });
    publisher.connect(harness.server);

    const client = await harness.connect(
      await harness.tokenFor({ role: 'OPERATEUR', unitId: NIA }),
    );
    const received = waitFor<AlertEvent>(client, 'alert:new');

    publisher.opened(NIA, alert());

    const event = await received;

    expect(event.at).toBe(AT.toISOString());
    expect(event.alert.id).toBe('55555555-5555-4555-8555-555555555555');
    expect(event.alert.type).toBe('ENTREE_ZONE_INTERDITE');
    expect(event.alert.severity).toBe('URGENTE');
    expect(event.alert.status).toBe('ACTIVE');
    expect(event.alert.triggeredAt).toBe(AT.toISOString());
    // Le motif voyage avec l'alerte : le bandeau doit pouvoir s'écrire sans un
    // second appel à l'API.
    expect(event.alert.context).toMatchObject({ geofenceName: 'Berge du fleuve' });
  });

  /**
   * Le volet « alertes » de TASKS.md 2.7 : une alerte de Niamey ne doit pas
   * atteindre la console de Tillabéri.
   */
  it("n'atteint pas un poste d'une autre unité", async () => {
    harness = await buildRealtimeHarness();
    const publisher = createAlertPublisher();
    publisher.connect(harness.server);

    const outsider = await harness.connect(
      await harness.tokenFor({ role: 'OPERATEUR', unitId: TIL }),
    );

    const silent = expectSilence(outsider, 'alert:new');
    publisher.opened(NIA, alert());

    expect(await silent).toBe(false);
  });

  /** Un poste de portée totale entre dans `global` et voit toutes les unités. */
  it('atteint un administrateur, quelle que soit l’unité concernée', async () => {
    harness = await buildRealtimeHarness();
    const publisher = createAlertPublisher();
    publisher.connect(harness.server);

    const admin = await harness.connect(await harness.tokenFor({ role: 'ADMIN', unitId: CMD }));
    const received = waitFor<AlertEvent>(admin, 'alert:new');

    publisher.opened(TIL, alert());

    expect((await received).alert.id).toBe(alert().id);
  });

  /**
   * Un poste présent dans `global` **et** dans la room de l'unité ne doit pas
   * recevoir l'alerte en double : `io.to([...])` prend l'union des rooms.
   */
  it('ne délivre pas deux fois au même socket', async () => {
    harness = await buildRealtimeHarness();
    const publisher = createAlertPublisher();
    publisher.connect(harness.server);

    const admin = await harness.connect(await harness.tokenFor({ role: 'ADMIN', unitId: CMD }));

    let count = 0;
    admin.on('alert:new', () => {
      count += 1;
    });

    publisher.opened(NIA, alert());
    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(count).toBe(1);
  });
});

describe('alert:update', () => {
  it("porte l'acquittement, son auteur et son instant", async () => {
    harness = await buildRealtimeHarness();
    const publisher = createAlertPublisher({ now: () => AT });
    publisher.connect(harness.server);

    const client = await harness.connect(
      await harness.tokenFor({ role: 'OPERATEUR', unitId: NIA }),
    );
    const received = waitFor<AlertStatusEvent>(client, 'alert:update');

    publisher.changed(
      NIA,
      alert({ status: 'ACQUITTEE', ackById: '99999999-0003-4000-8000-000000000003', ackAt: AT }),
    );

    const event = await received;

    expect(event.status).toBe('ACQUITTEE');
    expect(event.ackById).toBe('99999999-0003-4000-8000-000000000003');
    expect(event.ackAt).toBe(AT.toISOString());
    expect(event.vehicleId).toBe(VEHICLE);
  });

  /**
   * `resolution` voyage avec la clôture : sans elle, une alerte close
   * disparaîtrait de la liste sans dire par quoi elle a été réglée, et la
   * console devrait la recharger pour afficher le commentaire que PRD.md §2 F5
   * rend obligatoire.
   */
  it('porte le commentaire de résolution', async () => {
    harness = await buildRealtimeHarness();
    const publisher = createAlertPublisher({ now: () => AT });
    publisher.connect(harness.server);

    const client = await harness.connect(
      await harness.tokenFor({ role: 'OPERATEUR', unitId: NIA }),
    );
    const received = waitFor<AlertStatusEvent>(client, 'alert:update');

    publisher.changed(
      NIA,
      alert({ status: 'RESOLUE', resolvedAt: AT, resolution: 'équipage contacté, demi-tour' }),
    );

    const event = await received;

    expect(event.status).toBe('RESOLUE');
    expect(event.resolution).toBe('équipage contacté, demi-tour');
  });

  it("n'atteint pas un poste d'une autre unité", async () => {
    harness = await buildRealtimeHarness();
    const publisher = createAlertPublisher();
    publisher.connect(harness.server);

    const outsider = await harness.connect(
      await harness.tokenFor({ role: 'OPERATEUR', unitId: TIL }),
    );

    const silent = expectSilence(outsider, 'alert:update');
    publisher.changed(NIA, alert({ status: 'ACQUITTEE' }));

    expect(await silent).toBe(false);
  });
});

describe('publieur non branché', () => {
  /**
   * Une alerte enregistrée pendant le démarrage — avant que le serveur temps
   * réel n'existe — ne doit pas faire échouer la requête qui l'a produite. Elle
   * est en base ; la console la verra à sa prochaine lecture.
   */
  it('ne lève pas avant branchement', () => {
    const publisher = createAlertPublisher();

    expect(() => publisher.opened(NIA, alert())).not.toThrow();
    expect(() => publisher.changed(NIA, alert())).not.toThrow();
  });

  it('cesse de diffuser après débranchement', async () => {
    harness = await buildRealtimeHarness();
    const publisher = createAlertPublisher();
    publisher.connect(harness.server);

    const client = await harness.connect(
      await harness.tokenFor({ role: 'OPERATEUR', unitId: NIA }),
    );

    publisher.disconnect();

    const silent = expectSilence(client, 'alert:new');
    publisher.opened(NIA, alert());

    expect(await silent).toBe(false);
  });
});
