// Écoute du canal `position_new` (TASKS.md 4.3, ARCHITECTURE.md §2 étape 6).
//
// **Pourquoi `pg` et non Prisma** (nouvelle dépendance, signalée) :
// `LISTEN` n'est pas une requête, c'est un abonnement. Il exige une connexion
// dédiée qui reste ouverte et sur laquelle le serveur pousse des messages hors
// de tout cycle requête/réponse. Prisma n'expose rien de tel — son pool
// recyclerait la connexion, et le `LISTEN` disparaîtrait avec elle. Le pilote
// `pg` est celui sur lequel Prisma lui-même s'appuie côté Node, et c'est
// également la dépendance de `pg-boss`, que la phase 5 utilisera : elle entre
// donc dans l'arbre de toute façon.
//
// Une connexion, un abonnement, aucune requête : ce client ne lit jamais de
// données. Les lectures passent par Prisma comme partout ailleurs.
//
// **Ce que la reconnexion ne rattrape pas.** `pg_notify` ne conserve rien : les
// notifications émises pendant que la connexion est coupée sont perdues, sans
// remède côté serveur. C'est acceptable parce que le rattrapage existe déjà, du
// côté du client, sous une forme qui couvre aussi ce cas : `sync:request`
// redemande l'état des véhicules ayant bougé depuis un instant donné, quelle
// que soit la raison du trou. Le silence, lui, ne doit pas passer inaperçu —
// d'où `onError`, que le serveur journalise.

import { z } from 'zod';
import type { PositionUpdate } from '@sentinel/shared';
import pg from 'pg';

/** Canal du trigger `positions_notify_new` (migration `20260811100435`). */
export const POSITION_CHANNEL = 'position_new';

/**
 * Charge publiée par le trigger.
 *
 * Validée bien qu'elle vienne de notre propre base : ce qui arrive ici a
 * traversé une frontière — du SQL vers du TypeScript, par une chaîne JSON — et
 * c'est la définition même d'une entrée à valider. Le schéma
 * est aussi ce qui rend visible une migration oubliée : sans `serverTime`, les
 * trames sont refusées bruyamment plutôt que diffusées incomplètes.
 *
 * Il vit ici et non dans `@sentinel/shared` parce que le contrat qu'il décrit
 * est celui du trigger et de l'API, personne d'autre. L'exporter du paquet
 * partagé laisserait croire que le client le voit.
 */
export const positionNotificationSchema = z
  .object({
    vehicleId: z.uuid(),
    deviceTime: z.iso.datetime(),
    serverTime: z.iso.datetime(),
    lat: z.number().min(-90).max(90),
    lon: z.number().min(-180).max(180),
    speedKmh: z.number().nullable(),
    headingDeg: z.number().nullable(),
  })
  .strict();

export type PositionNotification = z.infer<typeof positionNotificationSchema>;

export type PositionListener = {
  /** Ouvre la connexion et s'abonne. Rend la main une fois l'abonnement pris. */
  start(): Promise<void>;
  /** Se désabonne et ferme. Idempotent. */
  stop(): Promise<void>;
};

export type ListenerOptions = {
  connectionString: string;
  onPosition: (position: PositionUpdate) => void;
  /** Panne de connexion ou trame illisible. Journalisée par l'appelant. */
  onError?: (error: Error) => void;
  /** Premier délai de reconnexion. Doublé à chaque échec, plafonné. */
  reconnectDelayMs?: number;
  maxReconnectDelayMs?: number;
};

const DEFAULT_RECONNECT_DELAY_MS = 1_000;
const DEFAULT_MAX_RECONNECT_DELAY_MS = 30_000;

/**
 * Décode une charge de notification.
 *
 * Rend `null` plutôt que de lever : une trame illisible ne doit pas interrompre
 * l'écoute des suivantes. Le motif remonte par `onError`, sans les coordonnées
 * — un journal applicatif ne porte pas de positions.
 */
function decode(payload: string | undefined): PositionNotification | null {
  if (payload === undefined) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return null;
  }

  const result = positionNotificationSchema.safeParse(parsed);
  return result.success ? result.data : null;
}

export function createPositionListener(options: ListenerOptions): PositionListener {
  const firstDelay = options.reconnectDelayMs ?? DEFAULT_RECONNECT_DELAY_MS;
  const maxDelay = options.maxReconnectDelayMs ?? DEFAULT_MAX_RECONNECT_DELAY_MS;

  let client: pg.Client | null = null;
  let retryTimer: NodeJS.Timeout | null = null;
  let delay = firstDelay;
  let stopped = false;

  const report = (error: Error): void => options.onError?.(error);

  function scheduleRetry(): void {
    if (stopped || retryTimer !== null) return;

    retryTimer = setTimeout(() => {
      retryTimer = null;
      void attempt();
    }, delay);

    // Le délai croît tant que la base ne revient pas : réessayer chaque seconde
    // pendant une panne prolongée remplirait le journal sans rien accélérer.
    delay = Math.min(delay * 2, maxDelay);
  }

  async function connect(): Promise<void> {
    if (stopped) return;

    const connection = new pg.Client({
      connectionString: options.connectionString,
      // Nommée pour être reconnaissable dans `pg_stat_activity` : une
      // connexion permanente qui n'exécute aucune requête ressemble sinon à
      // une fuite du pool.
      application_name: 'sentinel-api-listen',
    });

    // Posé avant `connect()` : une coupure côté serveur arrive en événement
    // `error`, et un client sans écouteur ferait tomber le processus.
    connection.on('error', (error: Error) => {
      report(error);
      // La reconnexion est déclenchée par la fermeture qui suit, pas ici : `pg`
      // émet parfois plusieurs erreurs pour une même panne.
    });

    connection.on('end', () => {
      if (client === connection) client = null;
      if (!stopped) scheduleRetry();
    });

    connection.on('notification', (message: pg.Notification) => {
      if (message.channel !== POSITION_CHANNEL) return;

      const decoded = decode(message.payload);

      if (decoded === null) {
        report(new Error(`charge illisible sur ${POSITION_CHANNEL}`));
        return;
      }

      options.onPosition(decoded);
    });

    try {
      await connection.connect();

      // Guillemets doubles : le nom du canal est un identifiant, et le seul
      // identifiant possible est cette constante — aucune interpolation
      // d'entrée utilisateur ne peut atteindre cette ligne.
      await connection.query(`LISTEN "${POSITION_CHANNEL}"`);
    } catch (error) {
      // Une connexion à moitié ouverte doit être refermée avant de réessayer,
      // sinon chaque tentative en laisse une derrière elle.
      connection.removeAllListeners('end');
      await connection.end().catch(() => undefined);
      throw error;
    }

    client = connection;
    delay = firstDelay;
  }

  /**
   * Une tentative de connexion, dont l'échec n'est jamais fatal.
   *
   * L'API doit démarrer même si PostgreSQL est momentanément injoignable :
   * refuser de servir l'authentification et le tableau de bord santé parce que
   * l'écoute d'un canal n'a pas pris serait une panne créée de toutes pièces.
   * L'abonnement se reprendra tout seul, et le rattrapage des clients
   * (`sync:request`) comblera le trou.
   */
  async function attempt(): Promise<void> {
    try {
      await connect();
    } catch (error) {
      report(error instanceof Error ? error : new Error(String(error)));
      scheduleRetry();
    }
  }

  return {
    async start(): Promise<void> {
      stopped = false;
      await attempt();
    },

    async stop(): Promise<void> {
      stopped = true;

      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }

      const connection = client;
      client = null;
      if (connection === null) return;

      // `removeAllListeners('end')` d'abord : la fermeture volontaire ne doit
      // pas déclencher la reconnexion prévue pour les coupures subies.
      connection.removeAllListeners('end');
      await connection.end();
    },
  };
}
