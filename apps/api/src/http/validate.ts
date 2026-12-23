// Validation des frontières HTTP.
//
// « Validation Zod à toutes les frontières : body, query, params. » Une seule
// fonction pour les trois, et un seul code de réponse — `422
// VALIDATION_FAILED` — pour que le frontend distingue sans ambiguïté « ta
// requête est mal formée » de « tu n'as pas le droit » ou « ça n'existe pas ».
//
// Le détail renvoyé se limite au chemin du champ et au message de la règle. Ni
// la valeur reçue, ni le corps brut : SECURITY.md §5 interdit de renvoyer la
// charge utile, et un mot de passe rejeté par la politique de complexité
// reviendrait sinon en clair dans la réponse — puis dans les journaux du
// navigateur.

import type { ZodType } from 'zod';

import { HttpError } from './errors';

/** Un champ refusé, tel que le client le reçoit. */
export type ValidationIssue = { path: string; message: string };

/**
 * Valide une valeur ou lève une 422.
 *
 * `source` ne sert qu'au journal : « query » ou « body » suffit à situer le
 * refus sans recopier ce qui a été reçu.
 */
export function parseOrThrow<T>(schema: ZodType<T>, value: unknown, source: string): T {
  const parsed = schema.safeParse(value);

  if (parsed.success) return parsed.data;

  const issues: ValidationIssue[] = parsed.error.issues.map((issue) => ({
    // Chemin vide pour une règle portant sur l'objet entier (`refine` de
    // niveau racine) : `''` ne dirait rien au client.
    path: issue.path.length > 0 ? issue.path.join('.') : '(racine)',
    message: issue.message,
  }));

  throw new HttpError(422, 'VALIDATION_FAILED', 'requête invalide', {
    details: issues,
    logDetail: `${source} : ${issues.map((issue) => issue.path).join(', ')}`,
  });
}

/**
 * Valide `req.query`.
 *
 * Express rend un objet dont les valeurs peuvent être des tableaux ou des
 * objets imbriqués — `?limit[]=1&limit[]=2` suffit. Les schémas de
 * `@sentinel/shared` sont `.strict()` et typent chaque champ : une forme
 * inattendue est refusée ici plutôt que coercée en silence quelques lignes
 * plus bas.
 */
export function parseQuery<T>(schema: ZodType<T>, query: unknown): T {
  return parseOrThrow(schema, query, 'query');
}

export function parseBody<T>(schema: ZodType<T>, body: unknown): T {
  return parseOrThrow(schema, body, 'body');
}

/**
 * Valide `req.params`.
 *
 * Un identifiant de route mal formé est une requête invalide (422), pas une
 * ressource absente (404) : renvoyer 404 sur `/alerts/pas-un-uuid` mélangerait
 * « cette alerte n'existe pas » — information réelle sur l'état du système —
 * avec « ce n'est pas un identifiant ».
 */
export function parseParams<T>(schema: ZodType<T>, params: unknown): T {
  return parseOrThrow(schema, params, 'params');
}
