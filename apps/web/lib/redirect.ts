import type { Actor } from '@sentinel/shared';

import { landingPathFor, navigationFor } from './nav';

/** Écrans de session : y renvoyer après une connexion réussie boucle. */
const AUTH_PATHS = new Set(['/login', '/change-password']);

/**
 * Chemin de retour accepté, ou `null`.
 *
 * `?next=` vient de l'URL, donc de n'importe qui : un lien
 * `…/login?next=https://exemple.invalid` transformerait l'écran de connexion
 * du poste en tremplin vers un site tiers, avec l'adresse du poste dans la
 * barre pendant toute la manœuvre. C'est la redirection ouverte, et elle se
 * ferme ici — au seul endroit qui lit ce paramètre.
 *
 * Quatre formes sont écartées :
 *
 * - tout ce qui ne commence pas par `/` : `https://…`, `javascript:…`, un
 *   chemin relatif qui se résoudrait selon la page courante ;
 * - `//hôte` : un chemin en apparence, une **autre origine** en pratique —
 *   c'est la forme protocole-relatif, et c'est celle qu'un contrôle naïf
 *   « ça commence par un slash » laisse passer ;
 * - toute barre oblique inverse : plusieurs navigateurs normalisent `\` en `/`
 *   *après* l'analyse, si bien que `/\exemple.invalid` redevient
 *   `//exemple.invalid` une fois la vérification passée ;
 * - les caractères de contrôle et les espaces, qui servent à faire passer les
 *   trois premières formes inaperçues.
 */
export function safeNextPath(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined || raw === '') return null;

  if (!raw.startsWith('/')) return null;
  if (raw.startsWith('//')) return null;
  if (raw.includes('\\')) return null;

  // Caractères de contrôle et espaces, écrits en comparaison de code plutôt
  // qu'en classe de caractères : la borne s'y écrirait avec une séquence
  // d'échappement, et il faudrait en plus désactiver `no-control-regex`.
  for (const char of raw) {
    if (char.charCodeAt(0) <= 0x20) return null;
  }

  const path = raw.split(/[?#]/)[0] ?? raw;
  if (AUTH_PATHS.has(path)) return null;

  return raw;
}

/**
 * Où conduire cet utilisateur après sa connexion.
 *
 * Le chemin demandé s'il est sûr **et** atteignable par son rôle ; sa page
 * d'accueil sinon. La seconde condition compte autant que la première : un
 * lien vers `/map` reçu par courrier et ouvert par un `ANALYSTE` — qui n'a pas
 * le temps réel — le déposerait sur un « accès refusé » juste après une
 * connexion réussie. Le renvoyer chez lui est plus juste que de l'y laisser.
 */
export function resolveDestination(actor: Actor, raw: string | null | undefined): string {
  const next = safeNextPath(raw);
  if (next === null) return landingPathFor(actor);

  const path = next.split(/[?#]/)[0] ?? next;
  // La racine passe par l'accueil plutôt que d'être honorée telle quelle. Ce
  // court-circuit compte depuis que `/` est une entrée de navigation : sans
  // lui, la comparaison de préfixe ci-dessous rendrait **toute** destination
  // atteignable dès qu'un rôle a le tableau de bord.
  if (path === '/') return landingPathFor(actor);

  const reachable = navigationFor(actor).some(
    (entry) => path === entry.href || path.startsWith(`${entry.href}/`),
  );

  return reachable ? next : landingPathFor(actor);
}
