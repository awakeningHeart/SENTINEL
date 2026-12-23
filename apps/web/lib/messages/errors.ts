import { ApiError, NetworkError, firstValidationMessage } from '../api/errors';

/**
 * Ce qu'on montre à l'opérateur quand une écriture de messagerie échoue.
 *
 * Deux phrases distinctes pour deux gestes distincts — envoyer et accuser
 * réception —, pour la même raison qu'entre zones et alertes : « rien n'a été
 * enregistré » ne dit pas la même chose selon qu'un ordre n'est pas parti ou
 * qu'un accusé n'a pas été posé. Le premier appelle une nouvelle tentative
 * immédiate, le second peut attendre.
 */

/** Échec d'un envoi : le message n'est pas parti. */
export function sendFailure(error: unknown): string {
  if (error instanceof NetworkError) {
    return 'Serveur injoignable : le message n’est pas parti.';
  }

  if (error instanceof ApiError) {
    // La diffusion demande un droit distinct de l'envoi individuel : c'est le
    // refus le plus probable ici, et le dire évite de chercher ailleurs.
    if (error.status === 403) return 'Votre rôle ne permet pas cet envoi.';
    if (error.status === 404) return 'Ce destinataire n’est plus visible.';
    if (error.status === 422) return firstValidationMessage(error) ?? 'Message refusé.';

    return error.message;
  }

  return 'Échec inattendu : le message n’est pas parti.';
}

/**
 * Échec d'un accusé.
 *
 * Le 422 mérite d'être repris tel quel : le serveur y nomme la transition
 * refusée (« ENVOYE → RECU » sur un message déjà lu), ce qui dit à l'opérateur
 * qu'un collègue est passé avant lui plutôt qu'une panne.
 */
export function acknowledgeFailure(error: unknown): string {
  if (error instanceof NetworkError) {
    return 'Serveur injoignable : l’accusé n’a pas été enregistré.';
  }

  if (error instanceof ApiError) {
    if (error.status === 403) return 'Votre rôle ne permet pas cette action.';
    if (error.status === 404) return 'Ce message n’existe plus.';
    if (error.status === 422) return firstValidationMessage(error) ?? 'Accusé refusé.';

    return error.message;
  }

  return 'Échec inattendu : l’accusé n’a pas été enregistré.';
}
