import { errorResponseSchema } from '@sentinel/shared';
import type { ErrorCode } from '@sentinel/shared';
import { z } from 'zod';

/**
 * Erreur renvoyée par l'API, telle que la voit le reste de l'application.
 *
 * `code` est la seule chose sur laquelle on branche du comportement
 * (`TOKEN_EXPIRED` → rafraîchir, `UNAUTHENTICATED` → écran de connexion) ;
 * `message` est fait pour être affiché, pas pour être testé.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly details: unknown;

  constructor(status: number, code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/**
 * Panne de transport : serveur injoignable, câble débranché, TLS refusé.
 *
 * Distincte d'`ApiError` parce que la conduite l'est aussi — une API qui
 * répond 403 a pris une décision, une API qui ne répond pas n'a rien décidé.
 * Le bandeau de connexion (tâche 7.6) s'appuie sur cette différence.
 */
export class NetworkError extends Error {
  constructor(message: string, cause: unknown) {
    // `cause` par le constructeur standard plutôt que par un champ : le
    // redéclarer masquerait celui d'`Error`, que les outils de journalisation
    // et la console du navigateur savent déjà dérouler.
    super(message, { cause });
    this.name = 'NetworkError';
  }
}

/**
 * Construit l'erreur correspondant à une réponse en échec.
 *
 * Une réponse d'erreur dont le corps n'est pas au contrat en reste une : un
 * proxy inverse, une page d'erreur HTML ou un corps vide sont des cas réels.
 * On retombe alors sur `INTERNAL` plutôt que de laisser remonter une erreur
 * d'analyse, qui masquerait le statut — la seule information encore fiable.
 */
export async function apiErrorFrom(response: Response): Promise<ApiError> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }

  const parsed = errorResponseSchema.safeParse(body);
  if (!parsed.success) {
    return new ApiError(response.status, 'INTERNAL', `réponse ${response.status} illisible`);
  }

  return new ApiError(response.status, parsed.data.code, parsed.data.error, parsed.data.details);
}

/** Vrai si l'erreur porte l'un de ces codes. */
export function hasCode(error: unknown, ...codes: readonly ErrorCode[]): boolean {
  return error instanceof ApiError && codes.includes(error.code);
}

/**
 * Détails d'une erreur `VALIDATION_FAILED`, tels que les produit l'API :
 * un chemin de champ et un message par règle enfreinte.
 */
const validationDetailsSchema = z.array(z.object({ path: z.string(), message: z.string() }));

/**
 * Premier motif de refus d'une erreur de validation.
 *
 * Le premier et non tous : la politique de mot de passe s'arrête au premier
 * manquement (`checkPassword` rend une seule raison), et empiler des messages
 * dont un seul est vrai à la fois brouillerait la correction à apporter.
 * `undefined` si l'erreur n'en porte pas — un serveur plus ancien, un proxy
 * qui a réécrit le corps.
 */
export function firstValidationMessage(error: ApiError): string | undefined {
  const parsed = validationDetailsSchema.safeParse(error.details);
  return parsed.success ? parsed.data[0]?.message : undefined;
}
