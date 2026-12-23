import { MESSAGE_BODY_MAX } from '@sentinel/shared';
import type { CreateMessageInput, MessageCode, MessageTarget } from '@sentinel/shared';

/**
 * Composition d'un message (TASKS.md 7.9, PRD.md §2 F4).
 *
 * Un message est **un code**, et un texte seulement si le code est `LIBRE`. Le
 * « seulement si » est aussi important que le « si » : un `RENFORT` accompagné
 * de texte serait un message à deux lectures — le code, que la machine traite,
 * et la phrase, que personne ne regarde. Le schéma partagé le refuse ; ce module
 * fait en sorte que l'interface ne le propose même pas.
 */
export type Draft = {
  readonly code: MessageCode | null;
  /** Texte du message libre. Ignoré pour tout autre code. */
  readonly body: string;
};

export const EMPTY_DRAFT: Draft = { code: null, body: '' };

/** Caractères restants pour un message libre. Négatif si le texte déborde. */
export function remaining(draft: Draft): number {
  return MESSAGE_BODY_MAX - draft.body.trim().length;
}

/**
 * Ce qui empêche l'envoi, en une phrase — `null` si rien.
 *
 * Une phrase et non un booléen, pour la même raison qu'au dessin de zone : un
 * bouton grisé sans motif fait recommencer, un motif fait corriger.
 */
export function draftIssue(draft: Draft): string | null {
  if (draft.code === null) return 'Choisissez un code.';

  if (draft.code === 'LIBRE') {
    if (draft.body.trim() === '') return 'Un message libre porte un texte.';
    if (remaining(draft) < 0) {
      return `Message trop long : ${MESSAGE_BODY_MAX} caractères au plus.`;
    }
  }

  return null;
}

/**
 * Le message à envoyer, ou `null` s'il n'est pas prêt.
 *
 * Le corps n'est joint **que** pour un `LIBRE` : le serveur refuse un texte
 * accompagnant un autre code, et le joindre quand même ferait échouer l'envoi
 * pour une raison que l'opérateur ne comprendrait pas — il n'a rien tapé.
 */
export function toInput(draft: Draft, target: MessageTarget): CreateMessageInput | null {
  if (draftIssue(draft) !== null || draft.code === null) return null;

  return {
    code: draft.code,
    target,
    ...(draft.code === 'LIBRE' ? { body: draft.body.trim() } : {}),
  };
}
