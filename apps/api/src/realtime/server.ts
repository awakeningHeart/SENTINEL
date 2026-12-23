// Serveur Socket.IO : handshake, rooms, présence, rattrapage
// (TASKS.md 4.1, 4.2, 4.4, 4.5).
//
// Ce fichier assemble ; il ne décide rien. L'authentification est dans
// `handshake.ts`, la traduction portée → rooms dans `rooms.ts`, le registre de
// présence dans `presence.ts`, le rattrapage dans `sync.ts`. Chacune de ces
// pièces se teste sans ouvrir de port ; ici on branche, et ce qui se vérifie
// est le branchement lui-même — sur de vrais sockets.
//
// Le point à ne pas manquer : **l'abonnement est prononcé ici, une fois, à
// partir du jeton** (SECURITY.md §3). Aucun événement client ne permet de
// rejoindre une room, et il n'y a rien à filtrer à l'émission — la room *est*
// le filtre.

import type {
  AlertEvent,
  AlertStatusEvent,
  ClientToServerEvents,
  PositionBatch,
  ServerToClientEvents,
  SyncResponse,
} from '@sentinel/shared';
import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import type { DefaultEventsMap, Socket } from 'socket.io';

import type { SocketState } from './handshake';
import type { PresenceRegistry } from './presence';
import { roomsForScope } from './rooms';
import type { SyncHandler } from './sync';

/** Ce que le serveur attache à chaque socket authentifié. */
export type SocketData = { state: SocketState };

export type RealtimeSocket = Socket<
  ClientToServerEvents,
  ServerToClientEvents,
  DefaultEventsMap,
  SocketData
>;

export type RealtimeIo = Server<
  ClientToServerEvents,
  ServerToClientEvents,
  DefaultEventsMap,
  SocketData
>;

export type RealtimeServer = {
  io: RealtimeIo;
  /** Diffuse un lot de positions vers les rooms visées. */
  emitPositions(rooms: string[], batch: PositionBatch): void;
  /** Diffuse une alerte fraîchement ouverte (TASKS.md 5.6). */
  emitAlert(rooms: string[], event: AlertEvent): void;
  /** Diffuse un changement d'état d'alerte : acquittement, clôture. */
  emitAlertUpdate(rooms: string[], event: AlertStatusEvent): void;
  /** Recalcule la liste de présence et l'envoie à chaque poste, filtrée. */
  broadcastPresence(): void;
  close(): Promise<void>;
};

export type RealtimeServerOptions = {
  httpServer: HttpServer;
  /** Rend l'état du socket, ou lève le refus à transmettre au client. */
  authenticateHandshake: (auth: unknown) => Promise<SocketState>;
  presence: PresenceRegistry;
  sync: SyncHandler;
  /** Origine autorisée. Jamais `*` : même règle qu'en REST (SECURITY.md §4). */
  webOrigin: string;
  /** Panne pendant le traitement d'un message client. Journalisée par l'appelant. */
  onError?: (error: Error) => void;
  now?: () => Date;
};

export function createRealtimeServer(options: RealtimeServerOptions): RealtimeServer {
  const now = options.now ?? ((): Date => new Date());

  const io: RealtimeIo = new Server(options.httpServer, {
    cors: { origin: options.webOrigin, credentials: true },
    // Le serveur ne distribue pas la bibliothèque cliente : le frontend
    // l'embarque dans son bundle, et exposer `/socket.io/socket.io.js` ne
    // ferait qu'ouvrir une surface de plus.
    serveClient: false,
  });

  io.use((socket, next) => {
    void options
      .authenticateHandshake(socket.handshake.auth)
      .then((state) => {
        socket.data.state = state;
        next();
      })
      // Les refus sont des `ExtendedError` construits par le handshake ; toute
      // autre panne (base injoignable pendant la résolution de portée) arrive
      // ici aussi et refuse la connexion, ce qui est le bon défaut.
      .catch((error: Error) => next(error));
  });

  /**
   * Envoie à chaque poste la liste de présence que sa portée autorise.
   *
   * Une émission par socket, et non une diffusion en room : deux postes de
   * portées différentes ne doivent pas recevoir la même liste, et une room
   * commune ne saurait pas les distinguer. Le coût est proportionnel au nombre
   * de consoles — quelques dizaines — pas au nombre de véhicules.
   */
  function broadcastPresence(): void {
    const at = now().toISOString();

    for (const socket of io.sockets.sockets.values()) {
      const state = socket.data.state;
      if (state === undefined) continue;

      socket.emit('presence:update', {
        at,
        operators: options.presence.visibleTo(state.scope),
      });
    }
  }

  io.on('connection', (socket: RealtimeSocket) => {
    const state = socket.data.state;

    // Impossible en pratique — le middleware refuse toute connexion sans état.
    // Le vérifier tout de même : la seule alternative serait un `!` qui ferait
    // taire la question au lieu d'y répondre.
    if (state === undefined) {
      socket.disconnect(true);
      return;
    }

    // `join` rend une promesse avec les adaptateurs distants ; avec celui en
    // mémoire, l'entrée est immédiate. Le `void` dit que l'attente n'a pas de
    // sens ici plutôt que de laisser la promesse flotter sans explication.
    void socket.join(roomsForScope(state.scope));

    options.presence.join(socket.id, state.user, state.connectedAt);
    broadcastPresence();

    /**
     * Coupure à l'expiration du jeton (SECURITY.md §1).
     *
     * Un jeton d'accès vaut quinze minutes. Sans cette minuterie, un socket
     * ouvert continuerait de recevoir des positions des heures durant sur une
     * autorisation périmée — et une réorganisation d'unités, ou une révocation
     * de compte, ne le rattraperait jamais. Le client rafraîchit son jeton et
     * reconnecte : sa boucle de reconnexion sait déjà le faire, et le
     * `sync:request` qui suit comble le trou.
     */
    const expiry =
      state.expiresAt === null
        ? null
        : setTimeout(
            () => socket.disconnect(true),
            Math.max(0, state.expiresAt.getTime() - now().getTime()),
          );

    socket.on('sync:request', (payload: unknown, ack?: (response: SyncResponse) => void) => {
      void options
        .sync(state.scope, payload)
        .then((response) => {
          // Deux chemins parce que les deux existent chez les clients : un
          // accusé de réception quand le client en fournit un, l'événement
          // `sync:response` sinon. Répondre par le seul accusé laisserait un
          // client sans `ack` attendre indéfiniment.
          if (typeof ack === 'function') ack(response);
          else socket.emit('sync:response', response);
        })
        .catch((error: unknown) => {
          options.onError?.(error instanceof Error ? error : new Error(String(error)));
        });
    });

    socket.on('disconnect', () => {
      if (expiry !== null) clearTimeout(expiry);
      options.presence.leave(socket.id);
      broadcastPresence();
    });
  });

  return {
    io,

    emitPositions(rooms: string[], batch: PositionBatch): void {
      if (rooms.length === 0) return;
      // `io.to([...])` prend l'union des rooms et ne délivre qu'une fois à un
      // socket qui en occupe plusieurs — un `ADMIN` dans `global` ne reçoit pas
      // le lot en double.
      io.to(rooms).emit('position:update', batch);
    },

    // Aucun regroupement, contrairement aux positions : une alerte est rare et
    // signifiante. La retarder d'un demi-battement n'économiserait rien et
    // décalerait le son du bandeau (PRD.md §2 F5).
    emitAlert(rooms: string[], event: AlertEvent): void {
      if (rooms.length === 0) return;
      io.to(rooms).emit('alert:new', event);
    },

    emitAlertUpdate(rooms: string[], event: AlertStatusEvent): void {
      if (rooms.length === 0) return;
      io.to(rooms).emit('alert:update', event);
    },

    broadcastPresence,

    async close(): Promise<void> {
      // Coupe les sockets, puis **ferme aussi le serveur HTTP attaché** :
      // c'est le comportement de `io.close()`, et le rappeler ici évite qu'un
      // appelant ne le referme derrière, ce qui lèverait `ERR_SERVER_NOT_RUNNING`.
      await io.close();
    },
  };
}
