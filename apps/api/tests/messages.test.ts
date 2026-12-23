// Messagerie tactique (TASKS.md 3.6 et 3.9).
//
// Trois routes, la matrice complète, et les deux mécanismes propres à ce module :
//
//   - la **visibilité en deux branches** : un message de véhicule suit son
//     véhicule, une diffusion suit son unité — celle du lecteur ou l'une de
//     celles dont il dépend. Le second cas est celui qu'on oublie : sans lui, une
//     diffusion générale du groupement n'atteindrait aucune compagnie ;
//   - les **transitions d'état**, strictement croissantes : un accusé ne se
//     reprend pas.

import { messageViewSchema, messagesPageSchema } from '@sentinel/shared';
import type { MessageView } from '@sentinel/shared';
import request from 'supertest';
import type { Response } from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';

import type { AuditRecord } from '../src/modules/audit/writer';
import { bodyOf, buildHarness, errorBody, CMD, NIA, TIL } from './helpers/build-app';
import type { Harness } from './helpers/build-app';
import { createFakeMessagesRepository } from './helpers/fake-repositories';
import type { FakeMessage } from './helpers/fake-repositories';
import { NIAMEY_VEHICLE, NOW, TILLABERI_VEHICLE, UNKNOWN_ID } from './helpers/fixtures';

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

const listOf = (response: Response): { messages: MessageView[]; nextCursor: string | null } =>
  bodyOf(response);
const viewOf = (response: Response): MessageView => bodyOf(response);

const NIAMEY_MESSAGE = 'dddddddd-0001-4000-8000-000000000001';
const TILLABERI_MESSAGE = 'dddddddd-0002-4000-8000-000000000002';
const GROUP_BROADCAST = 'dddddddd-0003-4000-8000-000000000003';
const NIAMEY_BROADCAST = 'dddddddd-0004-4000-8000-000000000004';
const HANDLED_MESSAGE = 'dddddddd-0005-4000-8000-000000000005';

const at = (minutesBeforeNow: number): string =>
  new Date(Date.parse(NOW) - minutesBeforeNow * 60_000).toISOString();

const MESSAGES: FakeMessage[] = [
  {
    id: NIAMEY_MESSAGE,
    code: 'RENFORT',
    direction: 'VEHICULE_VERS_PC',
    deviceTime: at(10),
    vehicleId: NIAMEY_VEHICLE.id,
    lat: 13.51,
    lon: 2.11,
  },
  {
    id: TILLABERI_MESSAGE,
    code: 'PANNE',
    direction: 'VEHICULE_VERS_PC',
    deviceTime: at(9),
    vehicleId: TILLABERI_VEHICLE.id,
    lat: 14.2,
    lon: 1.4,
  },
  // Diffusion émise par le groupement : adressée **au-dessus** des compagnies.
  {
    id: GROUP_BROADCAST,
    code: 'MISSION_RECUE',
    direction: 'PC_VERS_VEHICULE',
    deviceTime: at(8),
    targetUnitId: CMD,
  },
  {
    id: NIAMEY_BROADCAST,
    code: 'OBSERVATION',
    direction: 'PC_VERS_VEHICULE',
    deviceTime: at(7),
    targetUnitId: NIA,
  },
  {
    id: HANDLED_MESSAGE,
    code: 'RAS',
    direction: 'VEHICULE_VERS_PC',
    deviceTime: at(6),
    vehicleId: NIAMEY_VEHICLE.id,
    status: 'TRAITE',
  },
];

let harness: Harness;

beforeEach(() => {
  harness = buildHarness({
    decoyHash: 'sans objet : aucun test de ce fichier ne se connecte',
    users: [],
    messages: createFakeMessagesRepository(MESSAGES),
  });
});

type Actor = 'ADMIN' | 'COMMANDANT' | 'OPERATEUR' | 'ANALYSTE' | 'TERMINAL';

async function auth(actor: Actor, unitId: string): Promise<string> {
  return `Bearer ${await harness.tokenFor({ role: actor, unitId })}`;
}

const records = (): AuditRecord[] => harness.audit.mock.calls.map(([record]) => record);

describe('GET /messages — accès', () => {
  it('refuse une requête sans jeton', async () => {
    expect((await request(harness.app).get('/messages')).status).toBe(401);
  });

  /** PRD.md §1 : l'analyste n'a « pas de messagerie ». */
  it("refuse l'analyste", async () => {
    const response = await request(harness.app)
      .get('/messages')
      .set('Authorization', await auth('ANALYSTE', CMD));

    expect(response.status).toBe(403);
    expect(errorBody(response).code).toBe('FORBIDDEN');
  });

  it('refuse un compte machine', async () => {
    const response = await request(harness.app)
      .get('/messages')
      .set('Authorization', await auth('TERMINAL', NIA));

    expect(response.status).toBe(403);
  });
});

describe('GET /messages — visibilité', () => {
  it('rend à Niamey ses messages de véhicule et ses diffusions', async () => {
    const response = await request(harness.app)
      .get('/messages')
      .set('Authorization', await auth('OPERATEUR', NIA));

    const ids = listOf(response).messages.map((message) => message.id);

    expect(ids).toContain(NIAMEY_MESSAGE);
    expect(ids).toContain(NIAMEY_BROADCAST);
    expect(ids).not.toContain(TILLABERI_MESSAGE);
  });

  /**
   * Le cas qu'on oublie : une diffusion générale émise par le groupement est
   * adressée à une unité qui n'est **pas** dans la portée de l'opérateur — elle
   * est au-dessus de lui. Sans la remontée, l'ordre destiné à toute la flotte
   * n'atteindrait personne, et rien ne le signalerait.
   */
  it('montre à une compagnie la diffusion émise par le groupement', async () => {
    const response = await request(harness.app)
      .get('/messages')
      .set('Authorization', await auth('OPERATEUR', NIA));

    expect(listOf(response).messages.map((message) => message.id)).toContain(GROUP_BROADCAST);
  });

  it('ne montre pas à Tillabéri une diffusion adressée à Niamey', async () => {
    const response = await request(harness.app)
      .get('/messages')
      .set('Authorization', await auth('OPERATEUR', TIL));

    const ids = listOf(response).messages.map((message) => message.id);

    expect(ids).toContain(TILLABERI_MESSAGE);
    expect(ids).toContain(GROUP_BROADCAST);
    expect(ids).not.toContain(NIAMEY_BROADCAST);
    expect(ids).not.toContain(NIAMEY_MESSAGE);
  });

  it("rend tout à l'administrateur", async () => {
    const response = await request(harness.app)
      .get('/messages')
      .set('Authorization', await auth('ADMIN', CMD));

    expect(listOf(response).messages).toHaveLength(MESSAGES.length);
  });

  it("rend 404 quand le fil demandé est celui d'un véhicule d'une autre unité", async () => {
    const response = await request(harness.app)
      .get(`/messages?vehicleId=${TILLABERI_VEHICLE.id}`)
      .set('Authorization', await auth('OPERATEUR', NIA));

    // Une liste vide serait une réponse correcte mais ambiguë : indiscernable
    // d'un véhicule sans message.
    expect(response.status).toBe(404);
  });
});

describe('GET /messages — filtres et fil', () => {
  it('rend le fil du plus récent au plus ancien', async () => {
    const response = await request(harness.app)
      .get('/messages')
      .set('Authorization', await auth('ADMIN', CMD));

    const times = listOf(response).messages.map((message) => message.deviceTime);
    expect([...times]).toEqual([...times].sort().reverse());
  });

  it('rend une réponse conforme au schéma que la messagerie applique', async () => {
    /*
     * Le contrat vu du poste (TASKS.md 7.9).
     *
     * `apps/web` valide cette réponse par `messagesPageSchema` avant d'afficher
     * un fil : une réponse au bon statut mais à la mauvaise forme y devient une
     * erreur, pas une conversation silencieusement amputée. C'est le seul
     * endroit où les deux côtés de la frontière se rencontrent.
     */
    const response = await request(harness.app)
      .get('/messages')
      .set('Authorization', await auth('ADMIN', CMD));

    expect(messagesPageSchema.safeParse(bodyOf(response)).success).toBe(true);
  });

  it('filtre par véhicule, par état et par code', async () => {
    const token = await auth('ADMIN', CMD);

    const byVehicle = await request(harness.app)
      .get(`/messages?vehicleId=${NIAMEY_VEHICLE.id}`)
      .set('Authorization', token);
    const byStatus = await request(harness.app)
      .get('/messages?status=TRAITE')
      .set('Authorization', token);
    const byCode = await request(harness.app)
      .get('/messages?code=RENFORT')
      .set('Authorization', token);

    expect(
      listOf(byVehicle)
        .messages.map((message) => message.id)
        .sort(),
    ).toEqual([NIAMEY_MESSAGE, HANDLED_MESSAGE].sort());
    expect(listOf(byStatus).messages.map((message) => message.id)).toEqual([HANDLED_MESSAGE]);
    expect(listOf(byCode).messages.map((message) => message.id)).toEqual([NIAMEY_MESSAGE]);
  });

  it('pagine par curseur temporel', async () => {
    const token = await auth('ADMIN', CMD);

    const first = listOf(
      await request(harness.app).get('/messages?limit=2').set('Authorization', token),
    );
    expect(first.messages).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();

    const second = listOf(
      await request(harness.app)
        .get(`/messages?limit=2&before=${encodeURIComponent(first.nextCursor ?? '')}`)
        .set('Authorization', token),
    );

    const overlap = second.messages.filter((message) =>
      first.messages.some((seen) => seen.id === message.id),
    );
    expect(overlap).toEqual([]);
  });

  it('refuse une fenêtre inversée, une limite hors bornes, un champ inconnu', async () => {
    const token = await auth('ADMIN', CMD);

    expect(
      (
        await request(harness.app)
          .get('/messages?from=2026-08-12T10:00:00Z&to=2026-08-12T09:00:00Z')
          .set('Authorization', token)
      ).status,
    ).toBe(422);
    expect(
      (await request(harness.app).get('/messages?limit=500').set('Authorization', token)).status,
    ).toBe(422);
    expect(
      (await request(harness.app).get('/messages?fil=1').set('Authorization', token)).status,
    ).toBe(422);
  });

  it('rend la priorité du code et la position d’émission', async () => {
    const response = await request(harness.app)
      .get(`/messages/${NIAMEY_MESSAGE}`)
      .set('Authorization', await auth('OPERATEUR', NIA));

    expect(viewOf(response)).toMatchObject({
      code: 'RENFORT',
      // PRD.md §2 F4 : une demande de renfort est urgente, que l'équipage le
      // coche ou non.
      priority: 'URGENTE',
      position: { lat: 13.51, lon: 2.11 },
      status: 'ENVOYE',
    });
  });

  it("rend 404 sur un message d'une autre unité, comme sur un message inexistant", async () => {
    const foreign = await request(harness.app)
      .get(`/messages/${TILLABERI_MESSAGE}`)
      .set('Authorization', await auth('OPERATEUR', NIA));
    const unknown = await request(harness.app)
      .get(`/messages/${UNKNOWN_ID}`)
      .set('Authorization', await auth('OPERATEUR', NIA));

    expect(foreign.status).toBe(404);
    expect(errorBody(foreign)).toEqual(errorBody(unknown));
  });
});

describe('POST /messages', () => {
  const toVehicle = {
    code: 'MISSION_RECUE',
    target: { kind: 'vehicle', vehicleId: NIAMEY_VEHICLE.id },
  };

  it('refuse une requête sans jeton', async () => {
    expect((await request(harness.app).post('/messages').send(toVehicle)).status).toBe(401);
  });

  it("refuse l'analyste", async () => {
    const response = await request(harness.app)
      .post('/messages')
      .set('Authorization', await auth('ANALYSTE', CMD))
      .send(toVehicle);

    expect(response.status).toBe(403);
  });

  it('laisse un opérateur écrire à un véhicule de son unité', async () => {
    const response = await request(harness.app)
      .post('/messages')
      .set('Authorization', await auth('OPERATEUR', NIA))
      .send(toVehicle);

    expect(response.status).toBe(201);
    expect(viewOf(response)).toMatchObject({
      code: 'MISSION_RECUE',
      direction: 'PC_VERS_VEHICULE',
      vehicleId: NIAMEY_VEHICLE.id,
      status: 'ENVOYE',
    });
    // Le message rendu est relu par le poste avec le même schéma que le fil :
    // c'est lui qui apparaît dans la conversation sans attendre la relève.
    expect(messageViewSchema.safeParse(bodyOf(response)).success).toBe(true);
  });

  it("rend 404 sur un véhicule d'une autre unité", async () => {
    const response = await request(harness.app)
      .post('/messages')
      .set('Authorization', await auth('OPERATEUR', NIA))
      .send({ code: 'RAS', target: { kind: 'vehicle', vehicleId: TILLABERI_VEHICLE.id } });

    expect(response.status).toBe(404);
  });

  /**
   * Diffuser demande un droit distinct de l'envoi individuel : une diffusion
   * atteint des équipages qui ne peuvent pas la refuser.
   */
  it("refuse la diffusion à l'opérateur, l'accorde au commandant", async () => {
    const refused = await request(harness.app)
      .post('/messages')
      .set('Authorization', await auth('OPERATEUR', NIA))
      .send({ code: 'RAS', target: { kind: 'all' } });

    const accepted = await request(harness.app)
      .post('/messages')
      .set('Authorization', await auth('COMMANDANT', CMD))
      .send({ code: 'RAS', target: { kind: 'all' } });

    expect(refused.status).toBe(403);
    expect(accepted.status).toBe(201);
    // « Générale » signifie : à ma branche de l'organigramme.
    expect(viewOf(accepted).targetUnitId).toBe(CMD);
  });

  it('diffuse à une unité nommée, si elle est visible', async () => {
    const visible = await request(harness.app)
      .post('/messages')
      .set('Authorization', await auth('COMMANDANT', CMD))
      .send({ code: 'RAS', target: { kind: 'unit', unitId: NIA } });

    const foreign = await request(harness.app)
      .post('/messages')
      .set('Authorization', await auth('COMMANDANT', NIA))
      .send({ code: 'RAS', target: { kind: 'unit', unitId: TIL } });

    expect(visible.status).toBe(201);
    expect(viewOf(visible).targetUnitId).toBe(NIA);
    expect(foreign.status).toBe(404);
  });

  describe('validation du contenu (PRD.md §2 F4)', () => {
    // `object` et non `unknown` : c'est ce qu'attend `supertest`, et les cas de
    // ce bloc envoient tous un corps mal formé mais bien un objet.
    const post = async (body: object): Promise<Response> =>
      request(harness.app)
        .post('/messages')
        .set('Authorization', await auth('OPERATEUR', NIA))
        .send(body);

    it('exige un texte pour un message LIBRE', async () => {
      const response = await post({
        code: 'LIBRE',
        target: { kind: 'vehicle', vehicleId: NIAMEY_VEHICLE.id },
      });

      expect(response.status).toBe(422);
      expect(JSON.stringify(errorBody(response).details)).toContain('doit porter un texte');
    });

    /**
     * Un `RENFORT` accompagné de texte serait un message à deux lectures : le
     * code, que la machine traite, et la phrase, que personne ne verrait passer.
     */
    it('refuse un texte sur un message codé', async () => {
      const response = await post({
        code: 'RENFORT',
        body: 'et vite',
        target: { kind: 'vehicle', vehicleId: NIAMEY_VEHICLE.id },
      });

      expect(response.status).toBe(422);
    });

    it('refuse un texte de plus de 200 caractères', async () => {
      const response = await post({
        code: 'LIBRE',
        body: 'x'.repeat(201),
        target: { kind: 'vehicle', vehicleId: NIAMEY_VEHICLE.id },
      });

      expect(response.status).toBe(422);
    });

    it('refuse un code inconnu, une cible incomplète, un champ en trop', async () => {
      expect(
        (await post({ code: 'BONJOUR', target: { kind: 'vehicle', vehicleId: NIAMEY_VEHICLE.id } }))
          .status,
      ).toBe(422);
      expect((await post({ code: 'RAS', target: { kind: 'vehicle' } })).status).toBe(422);
      expect(
        (
          await post({
            code: 'RAS',
            urgent: true,
            target: { kind: 'vehicle', vehicleId: NIAMEY_VEHICLE.id },
          })
        ).status,
      ).toBe(422);
    });
  });
});

describe('PATCH /messages/:id/status', () => {
  const patch = async (id: string, status: string, actor: Actor = 'OPERATEUR', unitId = NIA) =>
    request(harness.app)
      .patch(`/messages/${id}/status`)
      .set('Authorization', await auth(actor, unitId))
      .send({ status });

  it('refuse une requête sans jeton', async () => {
    expect(
      (
        await request(harness.app)
          .patch(`/messages/${NIAMEY_MESSAGE}/status`)
          .send({ status: 'LU' })
      ).status,
    ).toBe(401);
  });

  it("refuse l'analyste", async () => {
    expect((await patch(NIAMEY_MESSAGE, 'LU', 'ANALYSTE', CMD)).status).toBe(403);
  });

  it('fait avancer l’état et horodate l’accusé', async () => {
    const response = await patch(NIAMEY_MESSAGE, 'LU');

    expect(response.status).toBe(200);
    expect(viewOf(response)).toMatchObject({ status: 'LU', readAt: NOW });
    expect(viewOf(response).handledAt).toBeNull();
  });

  it('accepte un saut en avant', async () => {
    // Un opérateur peut traiter un message sans l'avoir marqué « lu » : l'obliger
    // à passer par tous les états ferait produire des accusés qui ne
    // correspondent à rien.
    const response = await patch(NIAMEY_MESSAGE, 'TRAITE');

    expect(response.status).toBe(200);
    expect(viewOf(response)).toMatchObject({ status: 'TRAITE', readAt: NOW, handledAt: NOW });
  });

  /** Un accusé ne se reprend pas : la trace de lecture doit rester. */
  it('refuse un retour en arrière', async () => {
    const response = await patch(HANDLED_MESSAGE, 'LU');

    expect(response.status).toBe(422);
    expect(JSON.stringify(errorBody(response).details)).toContain('transition refusée');
  });

  it('refuse la répétition du même état', async () => {
    expect((await patch(HANDLED_MESSAGE, 'TRAITE')).status).toBe(422);
  });

  it('refuse un état inconnu', async () => {
    expect((await patch(NIAMEY_MESSAGE, 'ARCHIVE')).status).toBe(422);
  });

  it("rend 404 sur un message d'une autre unité, sans le modifier", async () => {
    expect((await patch(TILLABERI_MESSAGE, 'LU')).status).toBe(404);

    const untouched = await request(harness.app)
      .get(`/messages/${TILLABERI_MESSAGE}`)
      .set('Authorization', await auth('ADMIN', CMD));

    expect(viewOf(untouched).status).toBe('ENVOYE');
  });

  /**
   * Deux opérateurs acquittent le même message au même instant.
   *
   * La course se joue entre la lecture de l'état et l'écriture : les deux lisent
   * `ENVOYE`, la garde en base (`status = ENVOYE`) n'en laisse passer qu'un. Le
   * perdant ne doit pas recevoir d'erreur — l'état visé est atteint, simplement
   * pas par lui — mais l'état réel du message.
   *
   * Le dépôt est ici truqué pour perdre systématiquement la garde : c'est la
   * seule façon d'atteindre cette branche de façon déterministe, une vraie
   * concurrence ne se reproduisant pas à volonté.
   */
  it("rend l'état réel quand un autre opérateur a acquitté en premier", async () => {
    const repository = createFakeMessagesRepository(MESSAGES);
    harness = buildHarness({
      decoyHash: 'sans objet',
      users: [],
      messages: {
        ...repository,
        // La garde échoue : quelqu'un d'autre est passé entre la lecture et
        // l'écriture.
        advance: () => Promise.resolve(null),
      },
    });

    const response = await patch(NIAMEY_MESSAGE, 'LU');

    expect(response.status).toBe(200);
    expect(viewOf(response).status).toBe('ENVOYE');
  });
});

describe('journal d’audit (SECURITY.md §6)', () => {
  it('consigne une diffusion, avec son unité et son code', async () => {
    await request(harness.app)
      .post('/messages')
      .set('Authorization', await auth('COMMANDANT', CMD))
      .send({ code: 'MISSION_RECUE', target: { kind: 'all' } });
    await settle();

    expect(records()).toHaveLength(1);
    expect(records()[0]).toMatchObject({
      action: 'BROADCAST_MESSAGE',
      targetType: 'unit',
      targetId: CMD,
      metadata: { code: 'MISSION_RECUE', scope: 'generale' },
    });
  });

  /**
   * Le journal enregistre les actes dont la portée dépasse leur destinataire,
   * pas chaque échange de service.
   */
  it('ne consigne rien pour un message individuel', async () => {
    await request(harness.app)
      .post('/messages')
      .set('Authorization', await auth('OPERATEUR', NIA))
      .send({ code: 'RAS', target: { kind: 'vehicle', vehicleId: NIAMEY_VEHICLE.id } });
    await settle();

    expect(records()).toEqual([]);
  });

  it('ne consigne jamais le texte d’un message libre', async () => {
    await request(harness.app)
      .post('/messages')
      .set('Authorization', await auth('COMMANDANT', CMD))
      .send({ code: 'LIBRE', body: 'RDV au point Alpha à 14h', target: { kind: 'all' } });
    await settle();

    expect(JSON.stringify(records()[0])).not.toContain('Alpha');
  });

  it('ne consigne rien quand la diffusion est refusée', async () => {
    await request(harness.app)
      .post('/messages')
      .set('Authorization', await auth('OPERATEUR', NIA))
      .send({ code: 'RAS', target: { kind: 'all' } });
    await settle();

    expect(records()).toEqual([]);
  });
});
