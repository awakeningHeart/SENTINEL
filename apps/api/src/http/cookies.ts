// Cookie de rafraîchissement (SECURITY.md §1).
//
// Écrit avec `res.cookie`, fourni par Express. Lu par la fonction ci-dessous
// plutôt que par `cookie-parser` : le service n'a besoin de lire qu'un seul
// cookie, dont le contenu est un JWT — donc du `base64url` et deux points, un
// alphabet qui ne demande aucun décodage particulier. Une dépendance de plus
// pour huit lignes ne se justifie pas.

import { REFRESH_COOKIE_NAME, REFRESH_COOKIE_PATH } from '@sentinel/shared';
import type { CookieOptions, Response } from 'express';

/**
 * Attributs imposés par SECURITY.md §1.
 *
 * `httpOnly` : inaccessible à JavaScript, donc hors de portée d'une injection
 *   de script — c'est la raison d'être du cookie, là où le jeton d'accès reste
 *   en mémoire de l'application.
 * `secure` : posé sans condition, y compris en développement. Les navigateurs
 *   traitent `http://localhost` comme une origine sûre et acceptent l'attribut ;
 *   le rendre conditionnel créerait un écart entre ce qui est testé et ce qui
 *   est déployé, exactement là où il ne faut pas.
 * `sameSite: 'strict'` : le cookie n'accompagne aucune requête déclenchée par
 *   un autre site, ce qui ferme la falsification de requête inter-site sur les
 *   routes de session.
 * `path` : limité à `/auth`. Le jeton long n'est pas joint aux appels métier.
 */
const BASE_OPTIONS: CookieOptions = {
  httpOnly: true,
  secure: true,
  sameSite: 'strict',
  path: REFRESH_COOKIE_PATH,
};

export function setRefreshCookie(res: Response, token: string, expiresAt: Date): void {
  res.cookie(REFRESH_COOKIE_NAME, token, { ...BASE_OPTIONS, expires: expiresAt });
}

/**
 * Efface le cookie.
 *
 * Les attributs doivent être identiques à ceux de la pose — `path` compris —
 * sinon le navigateur considère qu'il s'agit d'un autre cookie et conserve
 * l'ancien : une déconnexion qui laisserait un jeton de rafraîchissement
 * valide dans le navigateur.
 */
export function clearRefreshCookie(res: Response): void {
  res.clearCookie(REFRESH_COOKIE_NAME, BASE_OPTIONS);
}

/**
 * Extrait un cookie de l'en-tête `Cookie`.
 *
 * Renvoie `undefined` plutôt que la chaîne vide pour un cookie absent ou vide :
 * un jeton vide n'est pas un jeton, et le distinguer éviterait au mieux un
 * appel de vérification inutile.
 */
export function readCookie(header: string | undefined, name: string): string | undefined {
  if (header === undefined) return undefined;

  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator === -1) continue;

    if (part.slice(0, separator).trim() !== name) continue;

    const value = part.slice(separator + 1).trim();
    return value.length > 0 ? decodeURIComponent(value) : undefined;
  }

  return undefined;
}
