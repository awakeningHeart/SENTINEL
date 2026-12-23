import { HISTORY_DEFAULT_WINDOW_MS } from '@sentinel/shared';

/**
 * Fenêtres temporelles de l'historique (TASKS.md 7.10, PRD.md §2 F3).
 *
 * Deux formes de saisie cohabitent et se rejoignent ici : des **durées
 * relatives** — « la dernière heure » — qui sont ce qu'on demande neuf fois sur
 * dix, et des **bornes absolues**, qui sont ce qu'on demande pour relire une
 * mission précise. Les deux produisent la même paire d'instants ISO, seule
 * forme que l'API accepte.
 *
 * **Tout l'échange avec le serveur est en UTC ; toute la saisie est en heure
 * locale.** C'est la source d'erreur du domaine : un champ `datetime-local`
 * rend « 2026-08-30T14:00 » sans dire dans quel fuseau, et l'envoyer tel quel
 * décalerait la fenêtre de l'écart du poste — deux heures de trace manquantes
 * en été, sans le moindre message. La conversion est donc faite ici, une fois,
 * et éprouvée par un aller-retour.
 */

export type Window = {
  /** Instants ISO en UTC, prêts à partir en paramètres de requête. */
  readonly from: string;
  readonly to: string;
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Durées proposées d'un clic. La dernière heure est le défaut de l'API. */
export const PRESETS: readonly {
  readonly id: string;
  readonly label: string;
  readonly ms: number;
}[] = [
  { id: 'heure', label: 'Dernière heure', ms: HISTORY_DEFAULT_WINDOW_MS },
  { id: 'trois-heures', label: '3 heures', ms: 3 * HOUR },
  { id: 'douze-heures', label: '12 heures', ms: 12 * HOUR },
  { id: 'jour', label: '24 heures', ms: 24 * HOUR },
];

/** Fenêtre se terminant maintenant, de la durée demandée. */
export function windowEndingNow(durationMs: number, now: Date): Window {
  return {
    from: new Date(now.getTime() - durationMs).toISOString(),
    to: now.toISOString(),
  };
}

/**
 * Durée d'une fenêtre, en millisecondes. `0` si l'une des bornes est illisible.
 *
 * Sert au libellé et au curseur de rejeu : une fenêtre dont la durée ne se
 * calcule pas ne peut pas être parcourue, et mieux vaut le savoir avant de
 * diviser par elle.
 */
export function durationOf(window: Window): number {
  const from = Date.parse(window.from);
  const to = Date.parse(window.to);

  return Number.isNaN(from) || Number.isNaN(to) ? 0 : Math.max(0, to - from);
}

/**
 * Ce qui empêche d'interroger l'historique avec cette fenêtre, ou `null`.
 *
 * Le serveur refuse déjà une fenêtre inversée (`positionsQuerySchema`) ; le
 * dire ici évite un aller-retour et surtout une ligne d'audit — chaque
 * consultation d'historique est journalisée (`VIEW_HISTORY`, SECURITY.md §6),
 * et une faute de saisie n'a pas à laisser de trace nominative.
 */
export function windowIssue(window: Window): string | null {
  const from = Date.parse(window.from);
  const to = Date.parse(window.to);

  if (Number.isNaN(from) || Number.isNaN(to)) return 'Dates incomplètes ou illisibles.';
  if (from > to) return 'La fin est antérieure au début.';
  if (from === to) return 'La fenêtre est vide : début et fin sont identiques.';

  return null;
}

/** Deux chiffres, pour composer une date locale à la main. */
const pad = (value: number): string => String(value).padStart(2, '0');

/**
 * Un instant ISO, rendu tel qu'un champ `datetime-local` l'attend — en heure
 * **locale**, à la minute.
 *
 * Écrit à la main plutôt que par `toISOString().slice(0, 16)`, qui est le
 * raccourci que tout le monde emploie et qui est faux : il rend l'heure UTC
 * dans un champ que le navigateur interprète en heure locale. Sur un poste à
 * UTC+1, l'opérateur verrait 13 h 00 pour une trace de 14 h 00.
 */
export function toLocalInput(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';

  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

/**
 * L'inverse : une saisie locale rendue en instant ISO UTC.
 *
 * `new Date('2026-08-30T14:00')` — sans fuseau — est interprété en heure locale
 * par la norme, ce qui est exactement ce que le champ a voulu dire. Une saisie
 * incomplète rend `null` plutôt qu'une date invalide qui traverserait
 * l'interface jusqu'à la requête.
 */
export function fromLocalInput(value: string): string | null {
  if (value.trim() === '') return null;

  const date = new Date(value);

  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
