// Postes de commandement simulés (TASKS.md 4.6).
//
// Vingt connexions Socket.IO authentifiées, qui ne font rien d'autre
// qu'écouter et chronométrer. La latence mesurée est l'écart entre le
// `deviceTime` de la position — posé par l'injecteur juste avant l'écriture en
// base — et son arrivée chez le client. Une seule machine, une seule horloge :
// la mesure n'est pas faussée par une dérive entre deux systèmes.
//
// Le jeton vient d'un vrai `POST /auth/login` : mesurer la diffusion sur une
// connexion obtenue par un chemin dérobé ne dirait rien de ce que vit un poste.

import type { PositionBatch, ServerToClientEvents } from '@sentinel/shared';
import { io } from 'socket.io-client';
import type { Socket } from 'socket.io-client';
import { z } from 'zod';

/** Réponse de `POST /auth/login`, réduite à ce dont l'outil a besoin. */
const loginResponseSchema = z.object({ accessToken: z.string().min(1) });

export async function login(api: string, username: string, password: string): Promise<string> {
  const response = await fetch(`${api}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });

  if (!response.ok) {
    throw new Error(`connexion refusée (${response.status}) : l'API est-elle démarrée ?`);
  }

  const parsed = loginResponseSchema.safeParse(await response.json());
  if (!parsed.success) throw new Error("réponse de connexion inattendue : pas de jeton d'accès");

  return parsed.data.accessToken;
}

export type Measurements = {
  /** Écart entre l'écriture d'une position et sa réception, en millisecondes. */
  latencies: number[];
  /** Lots reçus, toutes connexions confondues. */
  batches: number;
  /** Positions reçues, toutes connexions confondues. */
  positions: number;
};

export type ClientPool = {
  measurements: Measurements;
  close(): void;
};

type ListeningSocket = Socket<ServerToClientEvents, Record<string, never>>;

/** Ouvre `count` connexions et attend qu'elles soient toutes établies. */
export async function connectClients(
  api: string,
  token: string,
  count: number,
): Promise<ClientPool> {
  const measurements: Measurements = { latencies: [], batches: 0, positions: 0 };
  const sockets: ListeningSocket[] = [];

  const openings = Array.from({ length: count }, async () => {
    const socket: ListeningSocket = io(api, {
      auth: { token },
      transports: ['websocket'],
      // Une reconnexion silencieuse fausserait le taux de livraison : mieux
      // vaut qu'une coupure se voie dans le rapport.
      reconnection: false,
    });

    sockets.push(socket);

    socket.on('position:update', (batch: PositionBatch) => {
      const at = Date.now();

      measurements.batches += 1;
      measurements.positions += batch.positions.length;

      for (const position of batch.positions) {
        measurements.latencies.push(at - Date.parse(position.deviceTime));
      }
    });

    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('connect_error', (error: Error & { data?: { code?: string } }) => {
        reject(new Error(`handshake refusé : ${error.data?.code ?? error.message}`));
      });
    });
  });

  await Promise.all(openings);

  return {
    measurements,
    close(): void {
      for (const socket of sockets) socket.disconnect();
    },
  };
}
