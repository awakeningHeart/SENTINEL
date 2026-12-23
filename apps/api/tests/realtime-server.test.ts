// Serveur temps réel, sur de vrais sockets (TASKS.md 4.1, 4.2, 4.4, 4.5).
//
// **Ce fichier porte le volet Socket.IO de la tâche 2.7** : « un `OPERATEUR` de
// l'unité A ne peut lire aucune donnée de l'unité B (API et Socket.IO) ». Le
// volet API est complet depuis la phase 2 ; celui-ci ne pouvait pas s'écrire
// avant que le serveur temps réel n'existe.
//
// Rien n'est simulé du transport : serveur HTTP sur port éphémère, serveur
// Socket.IO, clients `socket.io-client`. Un test qui appellerait les
// gestionnaires à la main vérifierait sa propre plomberie et laisserait passer
// l'erreur qui compte — une room jointe sous un nom que l'émission n'utilise
// pas.
//
// Les assertions de cloisonnement sont **négatives** : il s'agit de prouver
// qu'un message n'arrive pas. Elles laissent donc s'écouler un vrai délai, ce
// qui coûte quelques dizaines de millisecondes et les rend concluantes.

import { GLOBAL_ROOM, unitRoom } from '@sentinel/shared';
import type { PositionBatch, PresenceUpdate } from '@sentinel/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createFakeRealtimeRepository } from './helpers/fake-repositories';
import type { FakeLastPosition } from './helpers/fake-repositories';
import { NIAMEY_VEHICLE, NOW, TILLABERI_VEHICLE } from './helpers/fixtures';
import {
  buildRealtimeHarness,
  expectSilence,
  requestSync,
  waitFor,
} from './helpers/realtime-harness';
import type { RealtimeHarness } from './helpers/realtime-harness';
import { CMD, NIA, TIL } from './helpers/units';

const AT = new Date(NOW);

const minutesAgo = (minutes: number): string =>
  new Date(AT.getTime() - minutes * 60_000).toISOString();

const POSITIONS: FakeLastPosition[] = [
  {
    vehicleId: NIAMEY_VEHICLE.id,
    lat: 13.51,
    lon: 2.11,
    deviceTime: minutesAgo(1),
    serverTime: minutesAgo(1),
  },
  {
    vehicleId: TILLABERI_VEHICLE.id,
    lat: 14.21,
    lon: 1.45,
    deviceTime: minutesAgo(2),
    serverTime: minutesAgo(2),
  },
];

/** Un lot plausible pour le véhicule de Niamey. */
const NIAMEY_BATCH: PositionBatch = {
  at: NOW,
  positions: [
    {
      vehicleId: NIAMEY_VEHICLE.id,
      lat: 13.51,
      lon: 2.11,
      speedKmh: 40,
      headingDeg: 90,
      deviceTime: minutesAgo(0),
      serverTime: minutesAgo(0),
    },
  ],
};

let harness: RealtimeHarness;

beforeEach(async () => {
  harness = await buildRealtimeHarness({
    repository: createFakeRealtimeRepository(POSITIONS),
    now: () => AT,
  });
});

afterEach(async () => {
  await harness.close();
});

describe('handshake', () => {
  it('refuse une connexion sans jeton', async () => {
    await expect(harness.connect('')).rejects.toThrow('UNAUTHENTICATED');
  });

  it('refuse un jeton invalide', async () => {
    await expect(harness.connect('pas.un.jeton')).rejects.toThrow('UNAUTHENTICATED');
  });

  /** PRD.md §1 : l'analyste n'a pas de temps réel. Le refus arrive au client. */
  it('refuse l’analyste avec un code exploitable par le client', async () => {
    const token = await harness.tokenFor({ role: 'ANALYSTE', unitId: CMD });

    await expect(harness.connect(token)).rejects.toThrow('FORBIDDEN');
  });

  it('accepte un opérateur', async () => {
    const token = await harness.tokenFor({ role: 'OPERATEUR', unitId: NIA });
    const client = await harness.connect(token);

    expect(client.connected).toBe(true);
  });
});

describe('abonnement automatique aux rooms', () => {
  it('abonne l’opérateur à la seule room de son unité', async () => {
    const token = await harness.tokenFor({ role: 'OPERATEUR', unitId: NIA });
    const client = await harness.connect(token);

    const sockets = await harness.server.io.fetchSockets();
    const rooms = [...(sockets[0]?.rooms ?? [])].filter((room) => room !== sockets[0]?.id);

    expect(rooms).toEqual([unitRoom(NIA)]);
    expect(client.connected).toBe(true);
  });

  it('abonne le commandant du groupement à ses trois unités', async () => {
    const token = await harness.tokenFor({ role: 'COMMANDANT', unitId: CMD });
    await harness.connect(token);

    const sockets = await harness.server.io.fetchSockets();
    const rooms = [...(sockets[0]?.rooms ?? [])].filter((room) => room !== sockets[0]?.id);

    expect(rooms.sort()).toEqual([unitRoom(CMD), unitRoom(NIA), unitRoom(TIL)].sort());
  });

  /**
   * L'administrateur entre dans `global` et dans aucune room d'unité :
   * l'énumérer unité par unité au handshake le rendrait aveugle à celles
   * créées ensuite.
   */
  it('place l’administrateur dans la room globale', async () => {
    const token = await harness.tokenFor({ role: 'ADMIN', unitId: CMD });
    await harness.connect(token);

    const sockets = await harness.server.io.fetchSockets();
    const rooms = [...(sockets[0]?.rooms ?? [])].filter((room) => room !== sockets[0]?.id);

    expect(rooms).toEqual([GLOBAL_ROOM]);
  });
});

describe('cloisonnement du flux (TASKS.md 2.7, volet Socket.IO)', () => {
  it('remet le lot à l’opérateur de l’unité concernée', async () => {
    const client = await harness.connect(
      await harness.tokenFor({ role: 'OPERATEUR', unitId: NIA }),
    );

    const received = waitFor<PositionBatch>(client, 'position:update');
    harness.emit([GLOBAL_ROOM, unitRoom(NIA)], NIAMEY_BATCH);

    expect((await received).positions[0]?.vehicleId).toBe(NIAMEY_VEHICLE.id);
  });

  it('ne remet rien à l’opérateur d’une autre unité', async () => {
    const tillaberi = await harness.connect(
      await harness.tokenFor({
        role: 'OPERATEUR',
        unitId: TIL,
        id: '99999999-0003-4000-8000-000000000033',
      }),
    );

    const silence = expectSilence(tillaberi, 'position:update');
    harness.emit([GLOBAL_ROOM, unitRoom(NIA)], NIAMEY_BATCH);

    expect(await silence).toBe(false);
  });

  it('remet le lot au commandant du groupement, qui voit les deux unités', async () => {
    const client = await harness.connect(
      await harness.tokenFor({ role: 'COMMANDANT', unitId: CMD }),
    );

    const received = waitFor<PositionBatch>(client, 'position:update');
    harness.emit([GLOBAL_ROOM, unitRoom(TIL)], {
      at: NOW,
      positions: [
        {
          vehicleId: TILLABERI_VEHICLE.id,
          lat: 14.21,
          lon: 1.45,
          speedKmh: null,
          headingDeg: null,
          deviceTime: minutesAgo(0),
          serverTime: minutesAgo(0),
        },
      ],
    });

    expect((await received).positions[0]?.vehicleId).toBe(TILLABERI_VEHICLE.id);
  });

  /**
   * Un socket présent dans `global` **et** dans une room d'unité ne recevrait
   * le lot qu'une fois — mais l'administrateur n'entre que dans `global`, et
   * c'est cette absence de doublon qu'on vérifie.
   */
  it('ne remet qu’une fois le lot à l’administrateur', async () => {
    const client = await harness.connect(await harness.tokenFor({ role: 'ADMIN', unitId: CMD }));

    let count = 0;
    client.on('position:update', () => {
      count += 1;
    });

    harness.emit([GLOBAL_ROOM, unitRoom(NIA)], NIAMEY_BATCH);
    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(count).toBe(1);
  });
});

describe('durée de vie du socket', () => {
  /**
   * Un jeton d'accès vaut quinze minutes (SECURITY.md §1) ; un socket peut
   * rester ouvert des heures. Sans coupure à l'expiration, l'autorisation
   * deviendrait perpétuelle et aucune révocation ne la rattraperait.
   *
   * L'horloge du serveur est avancée jusqu'à trois cents millisecondes avant
   * l'expiration : la connexion s'établit normalement, puis tombe — sans qu'un
   * test ait à patienter quinze minutes, et sans couper si tôt que le client
   * n'aurait pas fini de se connecter.
   */
  it('coupe la connexion à l’expiration du jeton', async () => {
    const almostExpired = 15 * 60 * 1_000 - 300;
    const expired = await buildRealtimeHarness({
      now: () => new Date(Date.now() + almostExpired),
    });

    try {
      const client = await expired.connect(
        await expired.tokenFor({ role: 'OPERATEUR', unitId: NIA }),
      );

      // L'état est relu plutôt qu'attendu par événement : `exp` est arrondi à
      // la seconde, la coupure peut donc précéder l'installation d'un écouteur
      // `disconnect`, et le test ne verrait jamais l'événement qu'il attend.
      const deadline = Date.now() + 3_000;
      while (client.connected && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }

      expect(client.connected).toBe(false);
    } finally {
      await expired.close();
    }
  });
});

describe('présence', () => {
  it('annonce l’arrivée d’un poste à ceux qui le voient', async () => {
    const commandant = await harness.connect(
      await harness.tokenFor({ role: 'COMMANDANT', unitId: CMD }),
    );

    const update = waitFor<PresenceUpdate>(commandant, 'presence:update');

    await harness.connect(
      await harness.tokenFor({
        role: 'OPERATEUR',
        unitId: NIA,
        username: 'veilleur-nia',
        id: '99999999-0003-4000-8000-000000000031',
      }),
    );

    expect((await update).operators.map((entry) => entry.username)).toContain('veilleur-nia');
  });

  it('n’annonce pas à Niamey un poste de Tillabéri', async () => {
    const niamey = await harness.connect(
      await harness.tokenFor({
        role: 'OPERATEUR',
        unitId: NIA,
        username: 'veilleur-nia',
        id: '99999999-0003-4000-8000-000000000031',
      }),
    );

    const seen: string[] = [];
    niamey.on('presence:update', (update) => {
      for (const entry of update.operators) seen.push(entry.username);
    });

    await harness.connect(
      await harness.tokenFor({
        role: 'OPERATEUR',
        unitId: TIL,
        username: 'veilleur-til',
        id: '99999999-0003-4000-8000-000000000032',
      }),
    );

    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(seen).not.toContain('veilleur-til');
  });

  it('retire un poste déconnecté de la liste des autres', async () => {
    const commandant = await harness.connect(
      await harness.tokenFor({ role: 'COMMANDANT', unitId: CMD }),
    );

    const operateur = await harness.connect(
      await harness.tokenFor({
        role: 'OPERATEUR',
        unitId: NIA,
        username: 'veilleur-nia',
        id: '99999999-0003-4000-8000-000000000031',
      }),
    );

    await waitFor<PresenceUpdate>(commandant, 'presence:update');

    const afterLeave = waitFor<PresenceUpdate>(commandant, 'presence:update');
    operateur.disconnect();

    expect((await afterLeave).operators.map((entry) => entry.username)).not.toContain(
      'veilleur-nia',
    );
  });
});

describe('rattrapage', () => {
  it('répond à sync:request par l’état des véhicules visibles', async () => {
    const client = await harness.connect(
      await harness.tokenFor({ role: 'OPERATEUR', unitId: NIA }),
    );

    const response = await requestSync(client, { since: minutesAgo(30) });

    expect(response.status).toBe('ok');
    expect(response.positions.map((position) => position.vehicleId)).toEqual([NIAMEY_VEHICLE.id]);
  });

  it('ne rattrape pas les positions d’une autre unité', async () => {
    const client = await harness.connect(
      await harness.tokenFor({ role: 'OPERATEUR', unitId: NIA }),
    );

    const response = await requestSync(client, { since: minutesAgo(30) });

    expect(response.positions.map((position) => position.vehicleId)).not.toContain(
      TILLABERI_VEHICLE.id,
    );
  });

  it('écarte une demande mal formée sans rompre la connexion', async () => {
    const client = await harness.connect(
      await harness.tokenFor({ role: 'OPERATEUR', unitId: NIA }),
    );

    const response = await requestSync(client, { since: 'hier' });

    expect(response.status).toBe('invalid');
    expect(client.connected).toBe(true);
  });

  /**
   * Un client sans accusé de réception doit recevoir la réponse quand même :
   * l'événement `sync:response` existe pour lui. Sans ce chemin, il
   * attendrait indéfiniment.
   */
  it('répond par un événement quand le client n’attend pas d’accusé', async () => {
    const client = await harness.connect(
      await harness.tokenFor({ role: 'OPERATEUR', unitId: NIA }),
    );

    const received = waitFor<{ status: string }>(client, 'sync:response');
    client.emit('sync:request', { since: minutesAgo(30) });

    expect((await received).status).toBe('ok');
  });
});
