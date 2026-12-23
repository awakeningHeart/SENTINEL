// Montage d'un serveur temps réel complet pour les tests.
//
// Un vrai serveur HTTP sur un port éphémère, un vrai serveur Socket.IO, de
// vrais clients Socket.IO. Rien n'est simulé du transport, et c'est la seule
// façon d'éprouver ce que la phase 4 promet : un abonnement décidé au
// handshake, des rooms qui cloisonnent, un lot qui arrive.
//
// Les seules pièces remplacées sont celles qui parlent à PostgreSQL — le dépôt
// temps réel et la lecture de l'arborescence. Handshake, jetons, rooms,
// présence, rattrapage sont le code de production.

import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Server as HttpServer } from 'node:http';

import type {
  ClientToServerEvents,
  PositionBatch,
  Role,
  ServerToClientEvents,
  SyncResponse,
} from '@sentinel/shared';
import { io as connect } from 'socket.io-client';
import type { Socket as ClientSocket } from 'socket.io-client';

import { createHandshakeAuthenticator } from '../../src/realtime/handshake';
import { createPresenceRegistry } from '../../src/realtime/presence';
import type { PresenceRegistry } from '../../src/realtime/presence';
import type { RealtimeRepository } from '../../src/realtime/repository';
import { createRealtimeServer } from '../../src/realtime/server';
import type { RealtimeServer } from '../../src/realtime/server';
import { createSyncHandler } from '../../src/realtime/sync';
import { createTokenService } from '../../src/modules/auth/tokens';
import { createUnitScopeResolver } from '../../src/modules/scope/visible-units';
import { createFakeRealtimeRepository } from './fake-repositories';
import { UNIT_TREE } from './units';

export const SECRET = 'secret-de-test-suffisamment-long-pour-hs256';

/** Un identifiant stable par rôle, comme dans le harnais HTTP. */
const ACTOR_IDS: Record<Role, string> = {
  ADMIN: '99999999-0001-4000-8000-000000000001',
  COMMANDANT: '99999999-0002-4000-8000-000000000002',
  OPERATEUR: '99999999-0003-4000-8000-000000000003',
  ANALYSTE: '99999999-0004-4000-8000-000000000004',
  TERMINAL: '99999999-0005-4000-8000-000000000005',
};

export type TestClient = ClientSocket<ServerToClientEvents, ClientToServerEvents>;

export type Actor = {
  role: Role;
  unitId: string;
  id?: string;
  username?: string;
  mustChangePassword?: boolean;
};

export type RealtimeHarness = {
  server: RealtimeServer;
  presence: PresenceRegistry;
  url: string;
  tokenFor(actor: Actor): Promise<string>;
  /** Ouvre un client authentifié. Rejette avec le code du refus si le handshake échoue. */
  connect(token: string): Promise<TestClient>;
  /** Diffuse un lot comme le ferait le flux de positions. */
  emit(rooms: string[], batch: PositionBatch): void;
  close(): Promise<void>;
};

export type HarnessOptions = {
  repository?: RealtimeRepository;
  now?: () => Date;
};

/** Les événements que le serveur pousse, tels que les tests les attendent. */
export type PushedEvent =
  'position:update' | 'presence:update' | 'sync:response' | 'alert:new' | 'alert:update';

/** Attend un événement, ou échoue au bout du délai. */
export function waitFor<T>(client: TestClient, event: PushedEvent, timeoutMs = 1_000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      client.off(event);
      reject(new Error(`aucun ${event} reçu en ${timeoutMs} ms`));
    }, timeoutMs);

    client.once(event, (payload: unknown) => {
      clearTimeout(timer);
      resolve(payload as T);
    });
  });
}

/**
 * Vérifie qu'aucun événement n'arrive dans le délai imparti.
 *
 * L'assertion négative du cloisonnement, et elle a besoin d'un vrai délai : un
 * message qui « n'arrive pas » ne se distingue d'un message en retard que par
 * le temps qu'on lui laisse. Cent millisecondes sur une boucle locale valent
 * plusieurs allers-retours.
 */
export function expectSilence(client: TestClient, event: PushedEvent, ms = 150): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let received = false;

    const listener = (): void => {
      received = true;
    };

    client.on(event, listener);
    setTimeout(() => {
      client.off(event, listener);
      resolve(received);
    }, ms);
  });
}

export async function buildRealtimeHarness(options: HarnessOptions = {}): Promise<RealtimeHarness> {
  const now = options.now ?? ((): Date => new Date());
  const repository = options.repository ?? createFakeRealtimeRepository();

  const tokens = createTokenService({ secret: SECRET, accessTtlMinutes: 15, refreshTtlDays: 7 });

  const scopeResolver = createUnitScopeResolver({
    descendantUnitIds: (rootId) => Promise.resolve(UNIT_TREE[rootId] ?? []),
    ttlMs: 0,
  });

  const presence = createPresenceRegistry();
  const httpServer: HttpServer = createServer();

  const server = createRealtimeServer({
    httpServer,
    authenticateHandshake: createHandshakeAuthenticator({ tokens, scopeResolver, now }),
    presence,
    sync: createSyncHandler({ repository, now }),
    webOrigin: 'http://localhost:3000',
    now,
  });

  // Port éphémère : deux fichiers de tests lancés en parallèle ne se disputent
  // pas un numéro codé en dur.
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = httpServer.address() as AddressInfo;
  const url = `http://127.0.0.1:${port}`;

  const clients: TestClient[] = [];

  return {
    server,
    presence,
    url,

    async tokenFor(actor: Actor): Promise<string> {
      const issued = await tokens.signAccess({
        id: actor.id ?? ACTOR_IDS[actor.role],
        username: actor.username ?? actor.role.toLowerCase(),
        fullName: actor.username ?? actor.role.toLowerCase(),
        role: actor.role,
        unitId: actor.unitId,
        mustChangePassword: actor.mustChangePassword ?? false,
      });

      return issued.token;
    },

    connect(token: string): Promise<TestClient> {
      const client: TestClient = connect(url, {
        auth: { token },
        // Un seul transport : le repli polling → websocket ajouterait une
        // reconnexion invisible au milieu des assertions de présence.
        transports: ['websocket'],
        // Les tests de refus vérifient *un* refus, pas la ténacité du client.
        reconnection: false,
      });

      clients.push(client);

      return new Promise<TestClient>((resolve, reject) => {
        client.once('connect', () => resolve(client));
        client.once('connect_error', (error: Error & { data?: { code?: string } }) => {
          reject(new Error(error.data?.code ?? 'CONNECT_ERROR'));
        });
      });
    },

    emit(rooms: string[], batch: PositionBatch): void {
      server.emitPositions(rooms, batch);
    },

    async close(): Promise<void> {
      for (const client of clients) client.disconnect();
      // `io.close()` ferme aussi le serveur HTTP attaché.
      await server.close();
    },
  };
}

/** Envoie `sync:request` et attend l'accusé. */
export function requestSync(client: TestClient, payload: unknown): Promise<SyncResponse> {
  return new Promise<SyncResponse>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('aucune réponse à sync:request')), 1_000);

    client.emit('sync:request', payload, (response: SyncResponse) => {
      clearTimeout(timer);
      resolve(response);
    });
  });
}
