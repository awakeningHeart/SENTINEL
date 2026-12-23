import type { FleetVehicle, MessageView } from '@sentinel/shared';

/**
 * Les fils de la messagerie, reconstitués côté client (TASKS.md 7.9).
 *
 * L'API ne rend pas d'agrégat par véhicule : elle rend un fil filtré ou les
 * derniers messages visibles. La colonne de gauche est donc **croisée** ici,
 * entre le répertoire de la flotte — qui donne les indicatifs et l'existence
 * des véhicules — et le dernier relevé de messages — qui donne l'activité.
 *
 * Ce croisement est le bon découpage : un fil sans message doit exister (on
 * écrit à un véhicule qui ne nous a rien dit), et un message sans véhicule
 * existe aussi (une diffusion). Les deux sources répondent chacune à une moitié
 * de la question, et aucune ne répond aux deux.
 */

/** Un fil : un véhicule, son dernier message, ce qui y attend une lecture. */
export type Thread = {
  readonly vehicleId: string;
  readonly callSign: string;
  /** `null` pour un véhicule dont aucun message ne figure dans le relevé. */
  readonly last: MessageView | null;
  /** Messages reçus que le poste n'a pas encore marqués lus. */
  readonly pending: number;
};

/**
 * Un message reçu et pas encore lu par le poste.
 *
 * `ENVOYE` et `RECU` sont les deux états qui précèdent l'accusé de lecture
 * (PRD.md §2 F4) : le premier dit que le terminal l'a émis, le second que le
 * serveur l'a enregistré. Ni l'un ni l'autre ne dit qu'un opérateur l'a vu.
 *
 * Le sens compte autant que l'état : un message **envoyé par le poste** est en
 * attente d'un accusé du terminal, ce qui n'est pas un travail pour l'opérateur
 * et n'a donc rien à faire dans un compteur qui appelle à agir.
 */
export function awaitsReading(message: MessageView): boolean {
  return (
    message.direction === 'VEHICULE_VERS_PC' &&
    (message.status === 'ENVOYE' || message.status === 'RECU')
  );
}

/** Les diffusions du relevé : pas de véhicule, une unité destinataire. */
export function broadcastsOf(messages: readonly MessageView[]): readonly MessageView[] {
  return messages.filter((message) => message.vehicleId === null);
}

/**
 * Un fil par véhicule visible, décoré de son activité récente.
 *
 * Les véhicules **hors service** sont conservés : un message reçu d'un véhicule
 * retiré du service depuis reste à lire, et le faire disparaître de la colonne
 * ferait disparaître le message avec lui.
 */
export function buildThreads(
  vehicles: readonly FleetVehicle[],
  recent: readonly MessageView[],
): readonly Thread[] {
  const byVehicle = new Map<string, MessageView[]>();

  for (const message of recent) {
    if (message.vehicleId === null) continue;

    const held = byVehicle.get(message.vehicleId) ?? [];
    held.push(message);
    byVehicle.set(message.vehicleId, held);
  }

  return vehicles.map((vehicle) => {
    const messages = byVehicle.get(vehicle.vehicleId) ?? [];

    return {
      vehicleId: vehicle.vehicleId,
      callSign: vehicle.callSign,
      // Le plus récent du relevé, quel qu'en soit l'ordre d'arrivée : un lot
      // différé remonte des messages antérieurs, qui ne sont pas les derniers.
      last: latest(messages),
      pending: messages.filter(awaitsReading).length,
    };
  });
}

function latest(messages: readonly MessageView[]): MessageView | null {
  return messages.reduce<MessageView | null>(
    (best, message) => (best === null || message.deviceTime > best.deviceTime ? message : best),
    null,
  );
}

/** Filtre par indicatif. Insensible à la casse et aux espaces, comme en flotte. */
export function filterThreads(threads: readonly Thread[], search: string): readonly Thread[] {
  const needle = search.trim().toLocaleLowerCase();
  if (needle === '') return threads;

  return threads.filter((thread) => thread.callSign.toLocaleLowerCase().includes(needle));
}

/**
 * Ordre de la colonne : ce qui attend une lecture, puis ce qui a parlé
 * récemment, puis le reste par indicatif.
 *
 * Les trois critères disent la même chose dans trois langues — « où est le
 * travail ? ». Un tri purement alphabétique enterrerait une demande de renfort
 * entre deux véhicules muets ; un tri purement chronologique ferait disparaître
 * de la vue les véhicules à qui l'on veut écrire.
 */
export function sortThreads(threads: readonly Thread[]): readonly Thread[] {
  return [...threads].sort((a, b) => {
    if (a.pending > 0 !== b.pending > 0) return a.pending > 0 ? -1 : 1;

    const aTime = a.last?.deviceTime ?? '';
    const bTime = b.last?.deviceTime ?? '';
    if (aTime !== bTime) return bTime.localeCompare(aTime);

    return a.callSign.localeCompare(b.callSign);
  });
}

/**
 * Le fil, du plus ancien au plus récent.
 *
 * L'API rend l'inverse — c'est le bon ordre pour paginer vers le passé — mais
 * une conversation se lit de haut en bas, le dernier mot en bas, comme toutes
 * les messageries. Le tri porte sur `deviceTime`, l'instant **vécu par
 * l'émetteur** : c'est lui qui fait foi, et un lot différé
 * reprend ainsi sa place dans la conversation au lieu de s'empiler à la fin.
 */
export function chronological(messages: readonly MessageView[]): readonly MessageView[] {
  return [...messages].sort((a, b) => {
    const byTime = a.deviceTime.localeCompare(b.deviceTime);

    // Départage stable pour deux messages du même instant : sans lui, l'ordre
    // dépendrait de celui de la réponse et pourrait changer d'un rendu à l'autre.
    return byTime !== 0 ? byTime : a.id.localeCompare(b.id);
  });
}

/** Nombre total de messages en attente de lecture, tous fils confondus. */
export function pendingTotal(threads: readonly Thread[]): number {
  return threads.reduce((total, thread) => total + thread.pending, 0);
}
