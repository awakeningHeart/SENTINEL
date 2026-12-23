import type { PositionPoint } from '@sentinel/shared';

/**
 * Moteur de rejeu (TASKS.md 7.10, PRD.md §2 F3 : « lecture chronologique
 * (play/pause, vitesse ×1 à ×60, curseur temporel) »).
 *
 * Entièrement pur : il ne connaît ni MapLibre, ni React, ni le temps qui passe.
 * On lui donne une trace et un instant, il rend la position à cet instant. Tout
 * ce qui bouge — la boucle d'animation, le curseur, le marqueur — se branche
 * dessus et s'en trouve éprouvable sans navigateur.
 *
 * **Le rejeu interpole entre deux trames, mais jamais à travers un trou.**
 * C'est la décision centrale du module. Deux positions séparées de dix secondes
 * décrivent un déplacement continu : les relier donne un mouvement fidèle. Deux
 * positions séparées d'une demi-heure de silence ne décrivent rien du tout —
 * faire glisser le marqueur entre elles montrerait un véhicule suivi pendant
 * une coupure de liaison, c'est-à-dire une trajectoire inventée. Au-delà du
 * seuil, la position est **maintenue** au dernier point connu et l'image porte
 * `holding` pour que l'interface le dise.
 */

/** Vitesses de lecture (PRD.md §2 F3 : de ×1 à ×60). */
export const SPEEDS = [1, 2, 5, 10, 30, 60] as const;
export type ReplaySpeed = (typeof SPEEDS)[number];

/**
 * Période de la boucle de lecture.
 *
 * Dix images par seconde : c'est assez pour donner le mouvement — le même
 * raisonnement qu'au regroupement des positions temps réel, où 500 ms suffisent
 * — et cent fois moins de réveils du rendu qu'une animation à la fréquence de
 * l'écran, pour un marqueur qu'aucun œil ne suit au pixel près.
 */
export const REPLAY_TICK_MS = 100;

/**
 * Trou de liaison au-delà duquel on cesse d'interpoler.
 *
 * Deux minutes : très au-dessus de la cadence nominale d'un terminal (10 à
 * 60 s), donc jamais atteint par un fonctionnement normal ; et bien en
 * dessous du seuil de `RETARD` du suivi temps réel (5 min), donc atteint dès
 * qu'une liaison commence réellement à manquer.
 */
export const REPLAY_MAX_GAP_MS = 2 * 60_000;

/** Un point de trace, son instant déjà analysé. */
export type TrackPoint = {
  readonly point: PositionPoint;
  readonly atMs: number;
};

export type Track = {
  readonly points: readonly TrackPoint[];
  readonly startMs: number;
  readonly endMs: number;
};

/** Une image du rejeu : où se trouve le véhicule à un instant donné. */
export type Frame = {
  readonly lat: number;
  readonly lon: number;
  readonly headingDeg: number | null;
  readonly speedKmh: number | null;
  /** Instant représenté. */
  readonly atMs: number;
  /** Rang du point qui porte cette position (le début du segment courant). */
  readonly index: number;
  /** La position est maintenue faute de trame : elle n'est pas interpolée. */
  readonly holding: boolean;
  /** Âge de la trame qui porte cette position, à l'instant représenté. */
  readonly ageMs: number;
};

/**
 * Prépare une trace pour le rejeu.
 *
 * Les instants sont analysés **une fois** : le faire à chaque image reviendrait
 * à relire cinq mille chaînes dix fois par seconde. Les points illisibles sont
 * écartés — un horodatage invalide produirait un `NaN` qui contaminerait toute
 * l'arithmétique du curseur — et l'ordre est rétabli plutôt que supposé : l'API
 * rend bien la trace par `device_time` croissant, mais le rejeu tout entier
 * repose sur cette propriété, et une seule inversion suffirait à faire reculer
 * le marqueur.
 *
 * `null` quand il ne reste rien à rejouer : une trace vide n'est pas un cas
 * d'erreur, c'est une fenêtre sans trame.
 */
export function buildTrack(points: readonly PositionPoint[]): Track | null {
  const parsed = points
    .map((point) => ({ point, atMs: Date.parse(point.deviceTime) }))
    .filter((entry) => !Number.isNaN(entry.atMs))
    .sort((a, b) => a.atMs - b.atMs);

  const first = parsed[0];
  const last = parsed.at(-1);
  if (first === undefined || last === undefined) return null;

  return { points: parsed, startMs: first.atMs, endMs: last.atMs };
}

/** Rang du dernier point à `atMs` ou avant. Recherche dichotomique. */
function indexAt(track: Track, atMs: number): number {
  let low = 0;
  let high = track.points.length - 1;

  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    const entry = track.points[middle];

    if (entry !== undefined && entry.atMs <= atMs) low = middle;
    else high = middle - 1;
  }

  return low;
}

const lerp = (a: number, b: number, ratio: number): number => a + (b - a) * ratio;

/**
 * La position à un instant donné.
 *
 * Le cap et la vitesse sont ceux du point de **départ** du segment, jamais
 * interpolés : un cap est une direction relevée à un instant, pas une moyenne,
 * et interpoler entre 350° et 10° donnerait 180° — l'exact opposé du mouvement.
 *
 * Avant le premier point, on rend le premier ; après le dernier, le dernier. Un
 * curseur placé hors de la trace ne doit pas faire disparaître le marqueur :
 * une fenêtre d'une heure peut ne contenir que dix minutes de trames, et le
 * véhicule était bien quelque part le reste du temps.
 */
export function frameAt(track: Track, atMs: number): Frame {
  const index = indexAt(track, atMs);
  const current = track.points[index];

  // `indexAt` rend toujours un rang valide sur une trace non vide, que
  // `buildTrack` garantit. Le repli existe pour le typage, pas pour un cas réel.
  if (current === undefined) {
    return {
      lat: 0,
      lon: 0,
      headingDeg: null,
      speedKmh: null,
      atMs,
      index: 0,
      holding: true,
      ageMs: 0,
    };
  }

  const next = track.points[index + 1];
  const ageMs = Math.max(0, atMs - current.atMs);

  const base = {
    headingDeg: current.point.headingDeg,
    speedKmh: current.point.speedKmh,
    atMs,
    index,
    ageMs,
  };

  // Dernier point de la trace, ou trou de liaison : la position est maintenue.
  // `holding` ne se déclenche qu'une fois le seuil franchi — un marqueur
  // annoncé « figé » deux secondes après chaque trame ne voudrait rien dire.
  if (next === undefined || next.atMs - current.atMs > REPLAY_MAX_GAP_MS) {
    return {
      ...base,
      lat: current.point.lat,
      lon: current.point.lon,
      holding: ageMs > REPLAY_MAX_GAP_MS,
    };
  }

  const span = next.atMs - current.atMs;
  const ratio = span <= 0 ? 0 : Math.min(1, Math.max(0, (atMs - current.atMs) / span));

  return {
    ...base,
    lat: lerp(current.point.lat, next.point.lat, ratio),
    lon: lerp(current.point.lon, next.point.lon, ratio),
    holding: false,
  };
}

/**
 * Fait avancer le curseur d'un battement de lecture.
 *
 * `elapsedRealMs` est le temps **réellement** écoulé, pas la période nominale :
 * un onglet en arrière-plan ou une machine chargée espace les battements, et
 * compter des périodes ferait prendre du retard au rejeu sur son propre
 * curseur. La butée est nette — on s'arrête sur la fin, jamais au-delà.
 */
export function advance(
  atMs: number,
  elapsedRealMs: number,
  speed: ReplaySpeed,
  endMs: number,
): { readonly atMs: number; readonly finished: boolean } {
  const next = atMs + Math.max(0, elapsedRealMs) * speed;

  return next >= endMs ? { atMs: endMs, finished: true } : { atMs: next, finished: false };
}

/** Avancement dans la fenêtre, de 0 à 1. `0` pour une fenêtre de durée nulle. */
export function progress(atMs: number, startMs: number, endMs: number): number {
  const span = endMs - startMs;
  if (span <= 0) return 0;

  return Math.min(1, Math.max(0, (atMs - startMs) / span));
}
