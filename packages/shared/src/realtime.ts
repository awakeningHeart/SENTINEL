// Contrat des événements Socket.IO (ARCHITECTURE.md §4, TASKS.md phase 4).
//
// Écrit ici et non dans `apps/api` parce que les deux extrémités du fil en
// dépendent : le serveur émet, `apps/web` reçoit, et un contrat recopié des
// deux côtés diverge au premier champ ajouté — le client continuerait de lire
// un `speed` que le serveur aurait renommé `speedKmh`, sans que rien n'échoue à
// la compilation.
//
// Trois choses vivent dans ce fichier, et rien d'autre :
//   - le **nom** des événements et la **forme** de leur charge utile ;
//   - les schémas Zod des messages **entrants** (validation à toutes les
//     frontières, « payload Socket.IO » nommément) ;
//   - les constantes de cadence que le client doit connaître pour interpréter
//     ce qu'il reçoit.
//
// Aucune logique de diffusion : elle est dans `apps/api/src/realtime`.

import { z } from 'zod';

import type { AlertStatus, AlertView } from './alerts';
import type { Role } from './permissions';

/**
 * Période de regroupement des positions (TASKS.md 4.3, ARCHITECTURE.md §7).
 *
 * Une trame par message WebSocket ferait, sur 200 véhicules à une trame toutes
 * les dix secondes, vingt messages par seconde et par client — vingt réveils du
 * fil de rendu pour déplacer des marqueurs qu'aucun œil ne distingue à cette
 * cadence. Un lot toutes les 500 ms rend deux images par seconde, ce qui suffit
 * à donner le mouvement, et divise le nombre de messages par le nombre de
 * véhicules ayant bougé dans l'intervalle.
 *
 * Le délai s'ajoute à la latence perçue ; il reste très en deçà des deux
 * secondes du critère de sortie de la phase 4.
 */
export const POSITION_BATCH_INTERVAL_MS = 500;

/**
 * Ancienneté maximale acceptée par `sync:request` (TASKS.md 4.4).
 *
 * Au-delà, le rattrapage n'a plus de sens : le serveur répond `tooOld` et le
 * client redemande l'instantané complet, qui coûte une requête de 200 lignes
 * plutôt qu'un parcours d'historique. Une heure couvre largement la coupure
 * réseau d'un poste de commandement ; une reconnexion après une nuit relève de
 * l'ouverture de session, pas du rattrapage.
 */
export const SYNC_MAX_WINDOW_MS = 60 * 60 * 1_000;

/**
 * Rooms de diffusion (ARCHITECTURE.md §4).
 *
 * Les noms sont produits par des fonctions plutôt qu'assemblés à la main chez
 * l'appelant : une room mal orthographiée ne provoque aucune erreur — elle
 * n'existe simplement pas, l'émission part dans le vide et personne ne reçoit
 * rien. C'est la panne la plus difficile à voir, et la seule protection est de
 * n'écrire le préfixe qu'une fois.
 *
 * `vehicle:<id>`, que cite ARCHITECTURE.md §4, n'est pas déclarée : aucun
 * abonnement par véhicule n'existe en phase 4, et un nom de room exporté sans
 * personne pour y entrer laisserait croire qu'il en existe un.
 */
export const GLOBAL_ROOM = 'global';
export const unitRoom = (unitId: string): string => `unit:${unitId}`;

/**
 * Une position telle qu'elle voyage sur le fil.
 *
 * De quoi déplacer un marqueur, rien de plus — le reste de la fiche véhicule se
 * lit par l'API. C'est la charge utile décrite par ARCHITECTURE.md §4, aux noms
 * de champs près : `speedKmh` et `headingDeg` portent leur unité, comme partout
 * ailleurs dans le code.
 *
 * **Les deux horodatages, toujours**. `deviceTime` dit de quand
 * date la position, `serverTime` de quand date sa réception. L'écart entre les
 * deux est précisément ce qui distingue un véhicule immobile d'un lot différé
 * qui vient d'arriver (scénario `rafale-differee`), et un client qui ne
 * recevrait que le premier afficherait « position vieille de 30 min » sur une
 * liaison rétablie à l'instant.
 */
export type PositionUpdate = {
  readonly vehicleId: string;
  readonly lat: number;
  readonly lon: number;
  readonly speedKmh: number | null;
  readonly headingDeg: number | null;
  readonly deviceTime: string;
  readonly serverTime: string;
};

/**
 * Un lot de positions, émis au plus une fois par période.
 *
 * ARCHITECTURE.md §4 décrit `position:update` comme portant *une* position et
 * §7 impose de « agréger les positions sur 500 ms et envoyer un lot ». Les deux
 * se concilient ainsi : un seul événement, dont la charge est la liste des
 * positions de la période. Le client itère, ce qu'il ferait de toute façon sur
 * une file de messages unitaires.
 *
 * **Une entrée par véhicule au plus.** Dans une période, seule la position la
 * plus récente d'un véhicule survit : les précédentes ne feraient que déplacer
 * le marqueur vers un point déjà dépassé. La trace complète, elle, se lit par
 * `GET /positions` — c'est la source qui fait foi pour l'historique.
 *
 * `at` est l'instant d'émission, référence des âges affichés : le client
 * raisonne en différences, jamais sur sa propre horloge (comme `generatedAt`
 * dans l'instantané de flotte).
 */
export type PositionBatch = {
  readonly at: string;
  readonly positions: readonly PositionUpdate[];
};

/**
 * Un opérateur connecté (PRD.md §2 F6 : « qui est connecté sur quel poste »).
 *
 * `connections` compte les sockets du même compte — un opérateur qui ouvre deux
 * onglets, ou dont le poste reconnecte avant l'expiration de l'ancien lien.
 * Sans ce compte, la liste ferait apparaître deux fois la même personne, ou
 * bien la ferait disparaître au premier onglet fermé.
 *
 * Ni identifiant de socket ni adresse IP : la liste est diffusée à tous les
 * postes de la portée, et rien de ce qui sert au diagnostic n'a à y figurer.
 *
 * Le nom complet n'y figure pas non plus, faute d'être dans le jeton d'accès
 * (`accessClaimsSchema`) : l'afficher imposerait une lecture de compte par
 * connexion, pour une donnée que l'interface peut joindre elle-même à partir de
 * l'identifiant.
 */
export type PresenceEntry = {
  readonly userId: string;
  readonly username: string;
  readonly role: Role;
  readonly unitId: string;
  /** Instant de la première connexion encore ouverte de ce compte. */
  readonly since: string;
  readonly connections: number;
};

/**
 * Liste de présence, filtrée par la portée du destinataire.
 *
 * Deux postes ne reçoivent donc pas la même liste, et c'est voulu : la présence
 * est une donnée d'unité comme une autre (SECURITY.md §3).
 */
export type PresenceUpdate = {
  readonly at: string;
  readonly operators: readonly PresenceEntry[];
};

/**
 * Réponse à `sync:request` (TASKS.md 4.4).
 *
 * Renvoie l'**état courant** des véhicules ayant émis depuis `since`, et non la
 * suite des trames manquées. Ce que le client a perdu pendant sa coupure, ce
 * sont des déplacements de marqueur ; les rejouer un par un ne l'avancerait
 * pas, seul compte l'endroit où chaque véhicule se trouve maintenant. La trace
 * détaillée de la coupure, si l'opérateur la demande, est un appel à
 * `GET /positions` — qui, lui, est indexé pour ça.
 *
 * Le statut, et non un simple tableau : une liste vide a trois causes qui
 * appellent trois conduites différentes, et les confondre laisserait un poste
 * afficher une carte figée en croyant que rien n'a bougé.
 *
 *   - `ok` : rattrapage effectué, `positions` fait foi ;
 *   - `too-old` : demande au-delà de `SYNC_MAX_WINDOW_MS`, le client doit
 *     recharger l'instantané complet ;
 *   - `invalid` : demande mal formée — un défaut du client, à corriger, pas à
 *     retenter.
 */
export const SYNC_STATUSES = ['ok', 'too-old', 'invalid'] as const;
export type SyncStatus = (typeof SYNC_STATUSES)[number];

export type SyncResponse = {
  readonly at: string;
  readonly status: SyncStatus;
  /** Borne demandée, telle qu'elle a été comprise. Nulle si la demande était illisible. */
  readonly since: string | null;
  readonly positions: readonly PositionUpdate[];
};

/**
 * Demande de rattrapage émise par le client.
 *
 * Validée comme n'importe quelle frontière : un `since` absent, mal formé ou
 * dans le futur ne doit pas produire une requête SQL. `.strict()` refuse les
 * champs inconnus — un client qui enverrait `{ from: … }` recevrait une erreur
 * plutôt qu'un rattrapage silencieusement complet.
 */
export const syncRequestSchema = z.object({ since: z.iso.datetime({ offset: true }) }).strict();

export type SyncRequest = z.infer<typeof syncRequestSchema>;

/**
 * Charge d'authentification du handshake (TASKS.md 4.1).
 *
 * Le jeton d'accès voyage dans `auth`, pas dans l'URL : une chaîne de requête
 * atterrit dans les journaux du reverse proxy et dans l'historique du
 * navigateur. Même raisonnement que pour l'en-tête `Authorization` côté REST
 * (SECURITY.md §1).
 */
export const handshakeAuthSchema = z.object({ token: z.string().min(1) }).strict();

export type HandshakeAuth = z.infer<typeof handshakeAuthSchema>;

/**
 * Motifs de refus du handshake, transmis dans `err.data.code`.
 *
 * Distingués pour que le client sache quoi faire : `TOKEN_EXPIRED` déclenche un
 * rafraîchissement puis une reconnexion, `UNAUTHENTICATED` renvoie à l'écran de
 * connexion, `FORBIDDEN` est définitif — inutile de retenter, le rôle n'a pas
 * accès au temps réel. Ce sont les mêmes codes que côté REST, volontairement :
 * le client a déjà une table de correspondance.
 */
export const REALTIME_ERROR_CODES = [
  'UNAUTHENTICATED',
  'TOKEN_EXPIRED',
  'FORBIDDEN',
  'PASSWORD_CHANGE_REQUIRED',
] as const;
export type RealtimeErrorCode = (typeof REALTIME_ERROR_CODES)[number];

/** Ce qui accompagne un refus, côté client : `socket.on('connect_error', …)`. */
export type RealtimeErrorData = { readonly code: RealtimeErrorCode };

/**
 * Ouverture d'une alerte (TASKS.md 5.6, ARCHITECTURE.md §4 `alert:new`).
 *
 * L'alerte **complète**, et non un identifiant à recharger : le bandeau de
 * PRD.md §2 F5 doit s'afficher avec son motif et sa sévérité à la seconde où
 * l'alerte s'ouvre, et une console qui répondrait à chaque alerte par un appel
 * REST arriverait en retard précisément quand il ne faut pas.
 *
 * Aucun regroupement, contrairement aux positions : une alerte est un événement
 * rare et signifiant, dont l'agrégation sur 500 ms n'économiserait rien et
 * retarderait le son.
 */
export type AlertEvent = {
  readonly at: string;
  readonly alert: AlertView;
};

/**
 * Changement d'état d'une alerte (`alert:update`).
 *
 * ARCHITECTURE.md §4 décrit `{ id, status, ackBy }`. Deux champs de plus sont
 * transmis, et chacun répond à une question que la console pose aussitôt :
 * `resolvedAt` / `resolution` — sans eux, une alerte close disparaîtrait de la
 * liste sans dire par quoi elle a été réglée, obligeant à la recharger pour
 * afficher le commentaire que PRD.md §2 F5 rend obligatoire. `vehicleId` permet
 * de retrouver la ligne sans index secondaire côté client.
 */
export type AlertStatusEvent = {
  readonly at: string;
  readonly id: string;
  readonly vehicleId: string;
  readonly status: AlertStatus;
  readonly ackById: string | null;
  readonly ackAt: string | null;
  readonly resolvedAt: string | null;
  readonly resolution: string | null;
};

/**
 * Événements serveur → client.
 *
 * Le type paramètre `Server` et `Socket` côté API, et `io()` côté web : une
 * émission avec la mauvaise charge ne compile pas. Les événements des phases
 * suivantes (`message:new`, `annotation:*`, `vehicle:status`) s'ajouteront ici —
 * ARCHITECTURE.md §4 les décrit, mais rien ne les émet encore et déclarer un
 * événement que personne ne produit laisserait croire le contraire.
 */
export type ServerToClientEvents = {
  'position:update': (batch: PositionBatch) => void;
  'presence:update': (update: PresenceUpdate) => void;
  'sync:response': (response: SyncResponse) => void;
  'alert:new': (event: AlertEvent) => void;
  'alert:update': (event: AlertStatusEvent) => void;
};

/**
 * Événements client → serveur.
 *
 * Il n'y a **pas** d'événement d'abonnement, et c'est le point important : les
 * rooms sont décidées au handshake à partir du jeton, jamais demandées par le
 * client (SECURITY.md §3). Un `subscribe(unitId)` serait exactement la porte
 * que la portée par unité sert à fermer.
 */
export type ClientToServerEvents = {
  /**
   * L'accusé est facultatif : un client peut préférer écouter `sync:response`.
   * Le serveur emprunte l'un ou l'autre chemin selon ce qu'il reçoit — sans
   * quoi un client sans accusé attendrait indéfiniment.
   */
  'sync:request': (payload: unknown, ack?: (response: SyncResponse) => void) => void;
};
