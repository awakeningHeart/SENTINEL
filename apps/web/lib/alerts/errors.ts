import { ApiError, NetworkError } from '../api/errors';

/**
 * Ce qu'on montre à l'opérateur quand un acquittement ou une clôture échoue.
 *
 * Jumelle de `lib/geofences/errors.ts`, et non factorisée avec elle : ce qui se
 * répète est la **forme** — un `instanceof`, un statut, une phrase — et ce qui
 * change est la phrase elle-même, c'est-à-dire tout ce qui compte à l'écran.
 * « Cette zone n'existe plus » et « cette alerte a déjà été traitée » n'appellent
 * pas la même conduite, et une fonction commune rendrait « cette ressource ».
 *
 * Le 409 mérite un mot : le serveur rend l'état courant plutôt qu'une erreur
 * quand une alerte est déjà acquittée (`router.ts`), donc ce cas ne devrait pas
 * remonter ici. S'il remontait quand même — version antérieure, proxy — la
 * phrase reste juste.
 */
export function alertWriteFailure(error: unknown): string {
  if (error instanceof NetworkError) {
    return 'Serveur injoignable : l’alerte n’a pas été mise à jour.';
  }

  if (error instanceof ApiError) {
    if (error.status === 403) return 'Votre rôle ne permet pas cette action.';
    if (error.status === 404) return 'Cette alerte n’existe plus.';
    if (error.status === 409) return 'Cette alerte a déjà été traitée.';

    return error.message;
  }

  return 'Échec inattendu : l’alerte n’a pas été mise à jour.';
}
