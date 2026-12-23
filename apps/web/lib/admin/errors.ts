import { z } from 'zod';

import { ApiError, NetworkError, firstValidationMessage } from '../api/errors';

const detailsSchema = z.array(z.object({ path: z.string(), message: z.string() }));

/**
 * Champ nommé par le serveur dans un refus.
 *
 * `firstValidationMessage` rend le **motif** (« déjà utilisé ») ; ici c'est le
 * **champ** qui manque à la phrase — savoir que l'identifiant de connexion est
 * pris, et non l'indicatif, est ce qui dit quoi corriger.
 */
function firstField(error: ApiError): string | undefined {
  const parsed = detailsSchema.safeParse(error.details);

  return parsed.success ? parsed.data[0]?.path : undefined;
}

/**
 * Ce qu'on montre à l'administrateur quand une écriture échoue.
 *
 * Le **409** est le refus propre à cet écran, et il mérite sa phrase : la
 * requête est bien formée, c'est la valeur qui est déjà prise. « Requête
 * invalide » enverrait relire une saisie correcte ; « déjà utilisé », avec le
 * champ que le serveur nomme, dit quoi changer.
 */
export function adminWriteFailure(error: unknown): string {
  if (error instanceof NetworkError) {
    return 'Serveur injoignable : rien n’a été enregistré.';
  }

  if (error instanceof ApiError) {
    if (error.status === 409) {
      const field = firstField(error);

      return field === undefined
        ? 'Cette valeur est déjà utilisée.'
        : `Cette valeur est déjà utilisée (${field}).`;
    }

    if (error.status === 403) return 'Votre rôle ne permet pas cette action.';
    if (error.status === 404) return 'Cet élément n’existe plus.';
    if (error.status === 422) return firstValidationMessage(error) ?? 'Saisie refusée.';

    return error.message;
  }

  return 'Échec inattendu : rien n’a été enregistré.';
}
