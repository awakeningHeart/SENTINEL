import { messageViewSchema, messagesPageSchema } from '@sentinel/shared';
import type {
  CreateMessageInput,
  MessageStatus,
  MessageView,
  MessagesPage,
} from '@sentinel/shared';

import type { ApiClient } from './client';

/**
 * Nombre de messages remontés dans la fiche véhicule.
 *
 * « Derniers messages » (TASKS.md 7.5), pas le fil entier : la fiche sert à
 * savoir où en est un véhicule, la conversation complète est l'écran de
 * messagerie. Cinq lignes tiennent sous la position sans faire défiler.
 */
export const SHEET_MESSAGE_LIMIT = 5;

/** Profondeur d'un fil dans l'écran de messagerie (TASKS.md 7.9). */
export const THREAD_LIMIT = 50;

/**
 * Profondeur du relevé qui alimente la liste des fils.
 *
 * Une seule requête sans filtre, d'où l'on tire le dernier message de chaque
 * véhicule et le nombre de messages en attente de lecture. L'API ne rend pas
 * d'agrégat par véhicule, et en réclamer un par fil ferait deux cents requêtes
 * pour afficher une colonne.
 *
 * Conséquence assumée : un véhicule silencieux depuis plus de cinquante
 * messages n'affiche pas de dernier message. Sa ligne existe quand même — elle
 * vient de la flotte, pas de la messagerie — et son fil se charge au clic.
 */
export const RECENT_LIMIT = 50;

/**
 * Cadence de relève de l'écran de messagerie.
 *
 * **C'est un sondage, et il est assumé.** Le contrat temps réel ne porte
 * aucun événement de messagerie : la note de la phase 4 le dit explicitement —
 * `message:*` n'est pas déclaré parce que rien ne l'émet. Sans lui, un message
 * reçu d'un équipage n'atteindrait l'écran qu'au prochain changement de fil.
 *
 * Le sondage est donc borné à ce que cet écran affiche, et à sa durée
 * d'affichage : vingt secondes, deux requêtes, et seulement pendant qu'un
 * opérateur regarde la messagerie. C'est sans commune mesure avec le sondage
 * que PRD.md §2 F2 interdit — deux cents postes rechargeant la flotte entière —
 * et cela reste une **rustine** : le jour où `message:new` existera, cette
 * constante disparaîtra avec elle.
 */
export const MESSAGES_REFRESH_MS = 20_000;

/**
 * Clés du cache de requêtes.
 *
 * La **profondeur entre dans la clé** : la fiche véhicule demande cinq
 * messages, l'écran de messagerie cinquante. Sans elle, les deux écriraient
 * dans la même entrée et le fil complet se ferait tronquer à cinq lignes par le
 * premier rafraîchissement de la fiche.
 */
export const messageKeys = {
  all: ['messages'] as const,
  lists: () => [...messageKeys.all, 'liste'] as const,
  recent: () => [...messageKeys.lists(), 'recents'] as const,
  forVehicle: (vehicleId: string, limit: number) =>
    [...messageKeys.lists(), 'vehicule', vehicleId, limit] as const,
};

/** Fil d'un véhicule, du plus récent au plus ancien. */
export function fetchVehicleMessages(
  client: ApiClient,
  vehicleId: string,
  limit: number,
  signal?: AbortSignal,
): Promise<MessagesPage> {
  return client.request('/messages', {
    schema: messagesPageSchema,
    query: { vehicleId, limit },
    ...(signal ? { signal } : {}),
  });
}

/**
 * Derniers messages visibles, tous véhicules confondus.
 *
 * Les diffusions y figurent aussi : elles n'ont pas de véhicule, et c'est de
 * cette liste que l'écran tire leur historique.
 */
export function fetchRecentMessages(
  client: ApiClient,
  signal?: AbortSignal,
): Promise<MessagesPage> {
  return client.request('/messages', {
    schema: messagesPageSchema,
    query: { limit: RECENT_LIMIT },
    ...(signal ? { signal } : {}),
  });
}

/** Envoie un message du poste : à un véhicule, ou en diffusion. */
export function sendMessage(client: ApiClient, input: CreateMessageInput): Promise<MessageView> {
  return client.request('/messages', {
    method: 'POST',
    body: input,
    schema: messageViewSchema,
  });
}

/**
 * Fait avancer l'état d'un message — l'accusé de PRD.md §2 F4.
 *
 * Le serveur refuse les retours en arrière et rend l'état réel quand deux
 * opérateurs acquittent en même temps : la réponse fait foi, jamais ce que
 * l'interface croyait avoir demandé.
 */
export function advanceMessageStatus(
  client: ApiClient,
  id: string,
  status: MessageStatus,
): Promise<MessageView> {
  return client.request(`/messages/${id}/status`, {
    method: 'PATCH',
    body: { status },
    schema: messageViewSchema,
  });
}
