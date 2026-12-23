// Contrat d'erreur de l'API — codes et forme de la réponse.
//
// Il vivait dans `apps/api/src/http/errors.ts`, qui reste l'endroit où les
// erreurs se construisent. Mais la liste des codes est une **frontière** : le
// frontend distingue « jeton expiré » (rafraîchir en silence) de « non
// authentifié » (retour à l'écran de connexion) sur ce code et sur rien
// d'autre — le texte, lui, peut être reformulé sans préavis. Deux copies de
// cette liste finiraient par diverger, et la divergence se manifesterait par
// une reconnexion automatique qui cesse de fonctionner, sans erreur nulle
// part.
//
// Le paquet ne dépend ni d'Express ni de Node : `apps/web` l'importe tel quel
//.

import { z } from 'zod';

export const ERROR_CODES = [
  'BAD_REQUEST',
  /** Nom de connexion ou mot de passe faux. Volontairement indistincts. */
  'INVALID_CREDENTIALS',
  /** Trop d'échecs consécutifs (SECURITY.md §1). */
  'ACCOUNT_LOCKED',
  'ACCOUNT_DISABLED',
  /** Aucun jeton, jeton illisible, ou session révoquée → écran de connexion. */
  'UNAUTHENTICATED',
  /** Jeton d'accès périmé → rafraîchissement silencieux puis nouvel essai. */
  'TOKEN_EXPIRED',
  /** Compte devant changer de mot de passe : seules les routes `/auth` passent. */
  'PASSWORD_CHANGE_REQUIRED',
  'FORBIDDEN',
  'NOT_FOUND',
  /**
   * Valeur déjà prise : identifiant de connexion, indicatif, numéro de série
   * (TASKS.md 7.13).
   *
   * Distinct de `VALIDATION_FAILED` parce que la correction l'est aussi : une
   * requête mal formée se corrige en relisant sa saisie, un doublon se corrige
   * en choisissant une autre valeur — ou en constatant que l'objet existe déjà.
   * Un poste antérieur à ce code lira « réponse illisible » et retombera sur
   * `INTERNAL`, ce qui reste un échec honnête.
   */
  'CONFLICT',
  'VALIDATION_FAILED',
  /**
   * Débit dépassé (SECURITY.md §4, TASKS.md 8.1).
   *
   * Distinct de tout le reste par la conduite à tenir : il n'y a rien à
   * corriger dans la requête, rien à reconnecter — il faut **attendre**, et
   * l'en-tête `Retry-After` dit combien. Un poste qui le confondrait avec un
   * refus d'authentification renverrait l'opérateur à l'écran de connexion au
   * pire moment.
   */
  'RATE_LIMITED',
  'INTERNAL',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

/**
 * Corps d'une réponse d'erreur.
 *
 * `error` est destiné à l'humain, `code` au programme, `details` aux erreurs de
 * validation (chemin du champ fautif). Le schéma est `loose()` : un champ
 * ajouté plus tard ne doit pas transformer une erreur 403 lisible en « réponse
 * illisible » côté client.
 */
export const errorResponseSchema = z
  .object({
    error: z.string(),
    code: z.enum(ERROR_CODES),
    details: z.unknown().optional(),
  })
  .loose();

export type ErrorResponse = z.infer<typeof errorResponseSchema>;
