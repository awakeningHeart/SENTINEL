import { REALTIME_ERROR_CODES, SYNC_MAX_WINDOW_MS } from '@sentinel/shared';
import type {
  AlertEvent,
  AlertStatusEvent,
  ClientToServerEvents,
  PositionBatch,
  RealtimeErrorCode,
  ServerToClientEvents,
  SyncResponse,
} from '@sentinel/shared';
import { io } from 'socket.io-client';
import type { Socket } from 'socket.io-client';

export type RealtimeSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

export type RealtimeHandlers = {
  /** Un lot de positions vient d'arriver. */
  readonly onBatch: (batch: PositionBatch) => void;
  /** Réponse à un rattrapage demandé après reconnexion. */
  readonly onSync: (response: SyncResponse) => void;
  /** Une alerte vient d'être ouverte (TASKS.md 5.6). */
  readonly onAlert: (event: AlertEvent) => void;
  /** Une alerte change d'état : acquittement ou clôture, d'où qu'ils viennent. */
  readonly onAlertStatus: (event: AlertStatusEvent) => void;
  /** Le lien change d'état. `error` n'est renseigné qu'en cas de refus. */
  readonly onStatus: (
    status: 'connexion' | 'connecte' | 'reconnexion' | 'refuse',
    error?: RealtimeErrorCode,
  ) => void;
  /** La session est perdue : le jeton ne vaut plus rien. */
  readonly onSessionLost: () => void;
};

export type RealtimeOptions = {
  readonly url: string;
  /** Jeton d'accès valide, renouvelé si besoin. `null` s'il n'y a plus de session. */
  readonly token: () => Promise<string | null>;
  readonly handlers: RealtimeHandlers;
  /** Injectable pour les tests. */
  readonly connect?: typeof io;
  readonly now?: () => number;
};

function errorCodeOf(error: unknown): RealtimeErrorCode | null {
  if (typeof error !== 'object' || error === null) return null;

  const data: unknown = (error as { data?: unknown }).data;
  if (typeof data !== 'object' || data === null) return null;

  const code: unknown = (data as { code?: unknown }).code;
  return REALTIME_ERROR_CODES.includes(code as RealtimeErrorCode)
    ? (code as RealtimeErrorCode)
    : null;
}

/**
 * Lien temps réel du poste (TASKS.md 7.6).
 *
 * Ne connaît ni React ni le cache de requêtes : il ouvre le socket, tient sa
 * boucle de reconnexion, demande le rattrapage et rend ce qu'il reçoit à des
 * rappels. C'est ce qui le rend éprouvable avec un faux `io`.
 *
 * **Le jeton est relu à chaque tentative de connexion.** Socket.IO conserve
 * l'objet `auth` fourni à la création et le rejouerait tel quel à chaque essai ;
 * or un jeton d'accès dure quinze minutes et le serveur coupe la connexion à
 * son expiration (`handshake.ts`). La forme fonction d'`auth` est appelée avant
 * chaque tentative : elle demande un jeton frais au coffre, qui le renouvelle
 * si nécessaire. Sans cela, un poste déconnecté au bout de quinze minutes
 * rejouerait indéfiniment un jeton mort.
 */
export class RealtimeLink {
  private socket: RealtimeSocket | null = null;
  private readonly options: RealtimeOptions;

  /**
   * Instant du dernier événement **serveur** reçu, en ISO.
   *
   * Sert de borne au rattrapage. Pris sur les horodatages du serveur et non sur
   * l'horloge du poste : c'est le serveur qui répondra à `sync:request`, et lui
   * donner une borne issue d'une autre horloge produirait soit un trou, soit un
   * rattrapage inutilement large.
   */
  private lastServerAt: string | null = null;

  /** Vrai après une première connexion : les suivantes sont des reconnexions. */
  private established = false;

  constructor(options: RealtimeOptions) {
    this.options = options;
  }

  /** Instant de référence connu du serveur. Exposé pour les tests. */
  get since(): string | null {
    return this.lastServerAt;
  }

  /**
   * Ouvre le lien.
   *
   * `reconnection` est laissée à Socket.IO, qui applique un recul exponentiel
   * avec gigue — réécrire cette boucle n'apporterait rien et vingt postes qui
   * reconnectent à la même seconde après une coupure de courant, si.
   */
  start(): void {
    if (this.socket !== null) return;

    const connect = this.options.connect ?? io;

    this.options.handlers.onStatus('connexion');

    const socket: RealtimeSocket = connect(this.options.url, {
      // Le jeton dans `auth`, jamais dans l'URL : une chaîne de requête
      // atterrit dans les journaux du proxy et l'historique du navigateur
      // (SECURITY.md §1).
      auth: (cb: (data: Record<string, unknown>) => void) => {
        void this.options.token().then(
          (token) => {
            cb({ token: token ?? '' });
          },
          () => {
            // Coffre injoignable : on tente quand même, le serveur refusera
            // proprement et la boucle réessaiera.
            cb({ token: '' });
          },
        );
      },
      transports: ['websocket', 'polling'],
      withCredentials: true,
    });

    socket.on('connect', () => {
      this.options.handlers.onStatus('connecte');

      // Rattrapage seulement après une **re**connexion : à la première, la
      // carte vient de charger l'instantané complet, qui est plus riche qu'un
      // rattrapage et déjà à jour.
      if (this.established) this.requestSync();
      this.established = true;
    });

    socket.on('disconnect', (reason) => {
      // `io client disconnect` est notre propre `stop()` : ne pas annoncer une
      // reconnexion qui n'aura pas lieu.
      if (reason === 'io client disconnect') return;
      this.options.handlers.onStatus('reconnexion');
    });

    socket.on('connect_error', (error: Error) => {
      const code = errorCodeOf(error);

      if (code === 'UNAUTHENTICATED' || code === 'PASSWORD_CHANGE_REQUIRED') {
        // Le jeton ne vaut plus rien : ce n'est pas au lien de le réparer.
        this.stop();
        this.options.handlers.onStatus('refuse', code);
        this.options.handlers.onSessionLost();
        return;
      }

      if (code === 'FORBIDDEN') {
        // Définitif : ce rôle n'a pas le temps réel (PRD.md §1). Retenter
        // toutes les secondes ne ferait que remplir le journal d'audit.
        this.stop();
        this.options.handlers.onStatus('refuse', code);
        return;
      }

      // `TOKEN_EXPIRED` et les pannes de transport se réparent d'elles-mêmes :
      // la tentative suivante redemandera un jeton, que le coffre renouvellera.
      this.options.handlers.onStatus(this.established ? 'reconnexion' : 'connexion');
    });

    socket.on('position:update', (batch) => {
      this.remember(batch.at);
      this.options.handlers.onBatch(batch);
    });

    socket.on('sync:response', (response) => {
      this.remember(response.at);
      this.options.handlers.onSync(response);
    });

    /*
     * Les alertes **n'avancent pas la borne de rattrapage**, et c'est délibéré.
     *
     * `lastServerAt` sert à une seule chose : redemander les *positions*
     * manquées après une coupure. Une alerte est publiée à l'instant où elle est
     * décidée, tandis que les positions voyagent par lots de 500 ms : retenir
     * l'instant d'une alerte avancerait la borne au-delà de positions qui n'ont
     * pas encore été envoyées, et la reconnexion sauterait par-dessus elles.
     *
     * Elles ne comptent pas non plus comme « lot reçu » pour l'indicateur de
     * fraîcheur : celui-ci mesure l'alimentation de la carte, et une alerte qui
     * le réarmerait masquerait exactement la panne qu'il sert à voir — un flux
     * de positions arrêté.
     */
    socket.on('alert:new', (event) => {
      this.options.handlers.onAlert(event);
    });

    socket.on('alert:update', (event) => {
      this.options.handlers.onAlertStatus(event);
    });

    this.socket = socket;
  }

  /** Ferme le lien et oublie ce qu'on savait du serveur. */
  stop(): void {
    this.socket?.removeAllListeners();
    this.socket?.disconnect();
    this.socket = null;
    this.established = false;
  }

  /**
   * Demande le rattrapage depuis le dernier instant connu.
   *
   * La borne est plafonnée à `SYNC_MAX_WINDOW_MS` : au-delà le serveur répond
   * `too-old`, et demander une fenêtre qu'on sait refusée coûte un aller-retour
   * pour rien. Sans instant connu — reconnexion avant toute réception — on
   * demande la fenêtre maximale plutôt que rien : le serveur tranchera.
   */
  private requestSync(): void {
    const socket = this.socket;
    if (socket === null) return;

    const now = (this.options.now ?? Date.now)();
    const floor = now - SYNC_MAX_WINDOW_MS;

    const known = this.lastServerAt === null ? null : Date.parse(this.lastServerAt);
    const since = known === null || Number.isNaN(known) ? floor : Math.max(known, floor);

    socket.emit('sync:request', { since: new Date(since).toISOString() });
  }

  private remember(at: string): void {
    // Jamais reculer : un lot peut arriver dans le désordre, et une borne qui
    // recule ferait redemander ce qu'on a déjà.
    if (this.lastServerAt === null || at > this.lastServerAt) this.lastServerAt = at;
  }
}
