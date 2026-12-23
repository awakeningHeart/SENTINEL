import { ApiError, NetworkError, firstValidationMessage } from '../api/errors';

/**
 * Ce qu'on montre à l'opérateur quand une écriture de zone échoue.
 *
 * Un tracé refusé n'est pas une panne : c'est une correction à apporter, et la
 * seule façon de l'apporter est de savoir laquelle. Le motif de PostGIS —
 * « Self-intersection at or near point 2.11 13.51 » — est technique et en
 * anglais, mais il **désigne le sommet fautif** ; le taire au profit d'un
 * « géométrie invalide » laisserait l'opérateur reprendre son polygone au
 * hasard. Il est donc repris tel quel, derrière une phrase qui le situe.
 *
 * Les autres refus sont traduits en une conduite : un 403 dit que le rôle ne
 * suffit pas, un 404 que la zone a disparu — probablement supprimée depuis un
 * autre poste, auquel cas insister ne servira à rien.
 */
export function zoneWriteFailure(error: unknown): string {
  if (error instanceof NetworkError) {
    return 'Serveur injoignable : rien n’a été enregistré.';
  }

  if (error instanceof ApiError) {
    if (error.status === 422) {
      const reason = firstValidationMessage(error);

      return reason === undefined
        ? 'Tracé refusé par le serveur.'
        : `Tracé refusé par le serveur : ${reason}`;
    }

    if (error.status === 403) return 'Votre rôle ne permet pas cette action.';
    if (error.status === 404) return 'Cette zone n’existe plus.';

    return error.message;
  }

  return 'Échec inattendu : rien n’a été enregistré.';
}
