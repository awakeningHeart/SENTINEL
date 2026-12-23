import type { PositionsStats, Stop } from '@sentinel/shared';

/**
 * Lecture des statistiques d'une fenêtre (TASKS.md 7.11, PRD.md §2 F3).
 *
 * Le serveur calcule ; ce module ne fait que dire **ce que les nombres
 * signifient**, et surtout ce qu'ils ne signifient pas. C'est là qu'un tableau
 * de bord se trompe : afficher « 2 h à l'arrêt » sur une fenêtre de 24 h laisse
 * croire que les 22 autres heures sont documentées, alors qu'on n'en sait rien.
 */

/**
 * Ce que les données couvrent réellement, face à ce qui a été demandé.
 *
 * `coveredMs` est l'écart entre la première et la dernière trame, **pas** la
 * largeur de la fenêtre. L'API raisonne déjà ainsi pour `movingMs` — « une
 * fenêtre de 24 h contenant deux heures de trace ne place pas le véhicule à
 * l'arrêt les vingt-deux autres » — et l'interface doit le montrer, sans quoi le
 * lecteur refait mentalement la division qui ne tient pas.
 */
export type Coverage = {
  /** Durée entre la première et la dernière trame. */
  readonly coveredMs: number;
  /** Largeur de la fenêtre demandée. */
  readonly windowMs: number;
  /** Part de la fenêtre effectivement documentée, de 0 à 1. */
  readonly ratio: number;
  /** Vrai quand la trace ne couvre qu'une partie de la fenêtre. */
  readonly partial: boolean;
};

/** Écart en millisecondes entre deux instants ISO, ou `0` si l'un est illisible. */
function spanOf(from: string | null, to: string | null): number {
  if (from === null || to === null) return 0;

  const start = Date.parse(from);
  const end = Date.parse(to);

  return Number.isNaN(start) || Number.isNaN(end) ? 0 : Math.max(0, end - start);
}

export function coverageOf(stats: PositionsStats): Coverage {
  const coveredMs = spanOf(stats.firstAt, stats.lastAt);
  const windowMs = spanOf(stats.from, stats.to);
  const ratio = windowMs <= 0 ? 0 : Math.min(1, coveredMs / windowMs);

  return {
    coveredMs,
    windowMs,
    ratio,
    // Cinq pour cent de marge : une trace qui commence dix secondes après le
    // début d'une fenêtre d'une heure la couvre, pour ce qui intéresse un
    // lecteur. Signaler cet écart-là ferait crier au trou en permanence.
    partial: windowMs > 0 && ratio < 0.95,
  };
}

/** Instant de début d'un arrêt, en millisecondes. C'est là qu'on place le curseur. */
export function stopStart(stop: Stop): number {
  const at = Date.parse(stop.from);

  return Number.isNaN(at) ? 0 : at;
}

/**
 * Vrai quand la fenêtre ne porte aucune trame.
 *
 * Distinct d'un véhicule immobile : `pointCount` à zéro veut dire « rien n'a été
 * mesuré », et toutes les statistiques qui suivent — distance nulle, vitesses
 * absentes — n'en sont que la conséquence. Les afficher comme des résultats
 * ferait passer un silence pour un stationnement.
 */
export function isEmpty(stats: PositionsStats): boolean {
  return stats.pointCount === 0;
}
