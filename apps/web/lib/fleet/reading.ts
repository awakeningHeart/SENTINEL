import { BATTERY_CRITICAL_PCT, DEFAULT_BATTERY_THRESHOLD_PCT } from '@sentinel/shared';
import type { FleetPosition } from '@sentinel/shared';

/**
 * Écart au-delà duquel une trame est tenue pour **différée**.
 *
 * En marche normale, une position part et arrive en quelques secondes : l'écart
 * entre `deviceTime` et `serverTime` se compte en secondes. Deux minutes ne
 * s'expliquent plus par la latence du lien, mais par un terminal qui a stocké
 * ses points hors couverture et les a renvoyés d'un coup — le scénario
 * `rafale-differee` du simulateur.
 *
 * La borne est un jugement, pas une règle du PRD. Elle sert uniquement à
 * nommer une situation à l'écran ; les deux âges sont affichés dans tous les
 * cas, et c'est eux qui font foi.
 */
export const DELAYED_AFTER_MS = 2 * 60_000;

export type PositionReading = {
  /** Âge de la position elle-même — quand le véhicule était là. */
  readonly positionAgeMs: number;
  /** Âge de sa réception — quand le poste l'a su. */
  readonly receivedAgeMs: number;
  /** Temps passé entre le relevé et la réception. */
  readonly transitMs: number;
  /** La trame a beaucoup attendu avant d'arriver : lot rattrapé. */
  readonly delayed: boolean;
};

/**
 * Les deux âges d'une position, vieillis du temps écoulé.
 *
 * **Les deux, toujours**. `deviceTime` dit de quand date la
 * position, `serverTime` de quand date sa réception, et c'est leur écart qui
 * distingue un véhicule immobile depuis trente minutes d'un lot différé arrivé
 * à l'instant. N'en montrer qu'un revient à confondre les deux — précisément
 * l'erreur que le double horodatage existe pour empêcher.
 *
 * Le vieillissement s'applique aux deux également : c'est le même temps qui
 * passe. L'écart, lui, ne bouge pas — il est figé à l'arrivée de la trame.
 */
export function readPosition(position: FleetPosition, elapsedMs: number): PositionReading {
  const elapsed = Math.max(0, elapsedMs);

  const positionAgeMs = position.ageMs + elapsed;
  const receivedAgeMs = position.receivedAgeMs + elapsed;

  // Une position ne peut pas être reçue avant d'être relevée. Un écart négatif
  // signale une horloge de terminal en avance, que l'ingestion tolère à cinq
  // minutes près : on le ramène à zéro plutôt que d'afficher un transit négatif.
  const transitMs = Math.max(0, positionAgeMs - receivedAgeMs);

  return {
    positionAgeMs,
    receivedAgeMs,
    transitMs,
    delayed: transitMs >= DELAYED_AFTER_MS,
  };
}

export type BatteryLevel = 'inconnu' | 'critique' | 'faible' | 'normal';

/**
 * Niveau de batterie, aux seuils **exacts** de la règle d'alerte.
 *
 * `batterieFaibleRule` déclenche strictement sous le seuil (`level >= seuil`
 * ne déclenche pas) et hausse la sévérité à `level <= 5`. La fiche emploie les
 * mêmes bornes et les mêmes comparaisons : un véhicule affiché « faible » sans
 * alerte ouverte, ou l'inverse, ferait douter de l'un ou de l'autre. Un test
 * vérifie que les deux coïncident.
 */
export function batteryLevel(pct: number | null): BatteryLevel {
  if (pct === null || !Number.isFinite(pct)) return 'inconnu';
  if (pct <= BATTERY_CRITICAL_PCT) return 'critique';
  if (pct < DEFAULT_BATTERY_THRESHOLD_PCT) return 'faible';

  return 'normal';
}
