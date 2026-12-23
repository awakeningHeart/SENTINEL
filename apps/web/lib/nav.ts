import { can } from '@sentinel/shared';
import type { Action, Actor, Resource } from '@sentinel/shared';

/** Nom de forme, résolu en tracé par `components/ui/icon.tsx`. */
export type NavIcon = 'dashboard' | 'map' | 'fleet' | 'history' | 'messages' | 'alerts' | 'admin';

export type NavEntry = {
  readonly href: string;
  readonly label: string;
  /** Phrase d'aide : infobulle, et `title` du document une fois sur la page. */
  readonly hint: string;
  readonly icon: NavIcon;
  /** Permission minimale sans laquelle l'entrée n'a aucun sens. */
  readonly needs: { readonly action: Action; readonly resource: Resource };
};

/**
 * Destinations de la barre de navigation.
 *
 * Chaque entrée déclare la permission qu'elle exige, et le filtrage passe par
 * `can` — jamais par un test de rôle écrit ici. La nuance
 * n'est pas cosmétique : `ANALYSTE` n'a pas `read` sur `position`, ce qui est
 * exactement la traduction de « pas de temps réel » (PRD.md §1). Écrire
 * `role !== 'ANALYSTE'` donnerait le même résultat aujourd'hui et le mauvais
 * le jour où un rôle s'ajoute.
 *
 * Masquer une entrée n'autorise rien : le serveur reste seul juge, et chaque
 * route API refait le contrôle (SECURITY.md §3). L'interface évite seulement
 * d'afficher une porte qui répondra 403.
 */
export const NAV_ENTRIES: readonly NavEntry[] = [
  {
    href: '/',
    label: 'TABLEAU DE BORD',
    hint: 'Situation de la flotte, alertes et messagerie sur un seul écran',
    icon: 'dashboard',
    /*
     * `read position`, comme la carte.
     *
     * Le tableau de bord est fait de temps réel : positions, états de liaison,
     * alertes en cours. L'`ANALYSTE`, à qui PRD.md §1 refuse le temps réel, n'y
     * verrait que des panneaux vides — sa page d'accueil reste l'historique,
     * sans que ce soit écrit nulle part : c'est la première entrée qu'il a le
     * droit de voir.
     */
    needs: { action: 'read', resource: 'position' },
  },
  {
    href: '/map',
    label: 'CARTE OPÉRATIONNELLE',
    hint: 'Situation temps réel de la flotte',
    icon: 'map',
    // La carte est le flux temps réel : c'est `position`, pas `history`.
    needs: { action: 'read', resource: 'position' },
  },
  {
    href: '/fleet',
    label: 'VÉHICULES',
    hint: 'Véhicules, états et dernières positions',
    icon: 'fleet',
    /*
     * `position`, et non `vehicle`.
     *
     * Correctif d'un défaut introduit en tâche 7.4 : l'entrée exigeait
     * `read vehicle`, que l'`ANALYSTE` possède, alors que la page appelle
     * `GET /fleet/snapshot`, fermé par `read position`. Il voyait donc un
     * lien qui le menait droit sur une erreur 403.
     *
     * C'est la permission qui a raison : le panneau affiche des positions
     * courantes et des statuts de liaison, c'est-à-dire du temps réel — ce
     * que PRD.md §1 refuse à l'analyste. Sa page d'accueil redevient
     * l'historique, ce qui est exactement son métier.
     */
    needs: { action: 'read', resource: 'position' },
  },
  {
    href: '/history',
    label: 'HISTORIQUE',
    hint: 'Traces passées, rejeu et exports',
    icon: 'history',
    needs: { action: 'read', resource: 'history' },
  },
  {
    href: '/messages',
    label: 'MESSAGERIE TACTIQUE',
    hint: 'Messagerie tactique avec les équipages',
    icon: 'messages',
    needs: { action: 'read', resource: 'message' },
  },
  {
    href: '/alerts',
    label: 'ALERTES',
    hint: 'Alertes automatiques à traiter',
    icon: 'alerts',
    needs: { action: 'read', resource: 'alert' },
  },
  {
    href: '/admin',
    label: 'ADMINISTRATION',
    hint: 'Comptes, terminaux et journal d’audit',
    icon: 'admin',
    needs: { action: 'read', resource: 'user' },
  },
];

/** Entrées visibles par cet acteur, dans l'ordre déclaré. */
export function navigationFor(actor: Actor): readonly NavEntry[] {
  return NAV_ENTRIES.filter((entry) => can(actor, entry.needs.action, entry.needs.resource));
}

/**
 * Page d'accueil de cet acteur.
 *
 * Le tableau de bord pour presque tout le monde, l'historique pour
 * l'`ANALYSTE` — sans
 * que ce soit écrit nulle part : c'est la première entrée qu'il a le droit de
 * voir. Une page d'accueil codée en dur à `/map` renverrait l'analyste sur un
 * écran vide dont il ne peut pas sortir.
 *
 * `/login` en dernier recours : un compte sans aucune destination n'a rien à
 * faire sur la console, et `canOpenSession` lui refuse déjà la connexion.
 */
export function landingPathFor(actor: Actor): string {
  return navigationFor(actor)[0]?.href ?? '/login';
}
