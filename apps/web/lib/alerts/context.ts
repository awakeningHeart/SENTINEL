import type { AlertView } from '@sentinel/shared';

import { formatAge, formatBattery, formatDistance, formatSpeed } from '../format';

/**
 * Lecture du contexte d'une alerte (`AlertEvidence`, figé au déclenchement).
 *
 * `context` est déclaré `unknown` de bout en bout : c'est une colonne `jsonb`,
 * écrite par la règle qui a décidé. Rien ne garantit sa forme au client — un
 * serveur plus récent, une règle ajoutée, une alerte d'une version antérieure.
 * Chaque champ est donc **vérifié** avant d'être lu, et une phrase manquante
 * vaut mieux qu'un `undefined` affiché au milieu d'une console.
 *
 * L'intérêt de ce contexte est qu'il rend l'alerte **auto-suffisante** :
 * l'indicatif du véhicule y est figé, ce qui permet d'afficher la console sans
 * charger la flotte. Ce n'est pas un détail — l'`ANALYSTE` lit les alertes mais
 * n'a pas `read position` (PRD.md §1), donc pas l'instantané de flotte. Une
 * console qui en dépendrait lui serait vide.
 *
 * Corollaire assumé : l'indicatif affiché est celui du **moment des faits**. Un
 * véhicule renommé depuis apparaîtra sous son ancien nom dans les alertes
 * anciennes, ce qui est la lecture juste d'un journal d'incident.
 */
type Evidence = Record<string, unknown>;

function evidenceOf(alert: AlertView): Evidence {
  const context: unknown = alert.context;

  return typeof context === 'object' && context !== null && !Array.isArray(context)
    ? (context as Evidence)
    : {};
}

function num(evidence: Evidence, key: string): number | null {
  const value = evidence[key];

  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function str(evidence: Evidence, key: string): string | null {
  const value = evidence[key];

  return typeof value === 'string' && value !== '' ? value : null;
}

/** Indicatif du véhicule au moment des faits, ou `null` si le contexte ne le porte pas. */
export function callSignOf(alert: AlertView): string | null {
  return str(evidenceOf(alert), 'callSign');
}

/**
 * Dernier endroit connu, quand la règle en a retenu un.
 *
 * `PERTE_COMM` nomme ses champs `lastLat` / `lastLon` — c'est de là que part
 * une recherche —, les autres règles donnent la position du fait constaté. Les
 * deux sont rendus ici sous une seule forme : l'affichage n'a pas à savoir
 * quelle règle a écrit quoi.
 */
export function positionOf(
  alert: AlertView,
): { readonly lat: number; readonly lon: number } | null {
  const evidence = evidenceOf(alert);
  const lat = num(evidence, 'lat') ?? num(evidence, 'lastLat');
  const lon = num(evidence, 'lon') ?? num(evidence, 'lastLon');

  return lat === null || lon === null ? null : { lat, lon };
}

const minutes = (value: number): string => formatAge(value * 60_000);

/**
 * Ce qui a été constaté, en une phrase.
 *
 * Le **fait et son seuil**, toujours les deux : « batterie à 19 % » ne dit pas
 * si c'est anormal, « seuil 20 % » sans la valeur ne dit pas ce qui s'est
 * passé. C'est aussi ce qui permet de reconnaître une règle mal configurée sans
 * ouvrir l'administration — une immobilisation déclenchée au bout de deux
 * minutes se voit immédiatement.
 *
 * `null` quand le contexte ne porte pas de quoi la construire : la console
 * affiche alors le type et l'heure, qui restent vrais. Inventer une phrase à
 * partir de champs absents serait la seule faute possible ici.
 */
export function explain(alert: AlertView): string | null {
  const evidence = evidenceOf(alert);

  switch (alert.type) {
    case 'IMMOBILISATION': {
      const still = num(evidence, 'stillMinutes');
      const threshold = num(evidence, 'thresholdMinutes');
      if (still === null) return null;

      return threshold === null
        ? `à l’arrêt depuis ${minutes(still)}`
        : `à l’arrêt depuis ${minutes(still)}, seuil ${minutes(threshold)}`;
    }

    case 'PERTE_COMM': {
      const silence = num(evidence, 'silenceMinutes');
      const threshold = num(evidence, 'thresholdMinutes');
      if (silence === null) return null;

      return threshold === null
        ? `silence de ${minutes(silence)}`
        : `silence de ${minutes(silence)}, seuil ${minutes(threshold)}`;
    }

    case 'BATTERIE_FAIBLE': {
      const level = num(evidence, 'batteryPct');
      const threshold = num(evidence, 'thresholdPct');
      if (level === null) return null;

      const critical = evidence['critical'] === true;
      const base =
        threshold === null
          ? `batterie à ${formatBattery(level)}`
          : `batterie à ${formatBattery(level)}, seuil ${formatBattery(threshold)}`;

      // Le niveau critique est dit, pas seulement traduit en sévérité : c'est
      // lui qui annonce l'extinction prochaine du terminal, donc la perte de
      // liaison qui suivra.
      return critical ? `${base} — niveau critique` : base;
    }

    case 'EXCES_VITESSE': {
      const speed = num(evidence, 'speedKmh');
      const max = num(evidence, 'maxSpeedKmh');
      const over = num(evidence, 'overByKmh');
      if (speed === null) return null;

      if (max === null || over === null) return formatSpeed(speed);

      return `${formatSpeed(speed)}, ${formatSpeed(over)} au-dessus du seuil du type (${formatSpeed(max)})`;
    }

    case 'SORTIE_DE_ZONE': {
      const zone = str(evidence, 'geofenceName');
      const distance = num(evidence, 'distanceOutsideM');
      if (zone === null) return null;

      return distance === null
        ? `sorti de « ${zone} »`
        : `à ${formatDistance(distance)} hors de « ${zone} »`;
    }

    case 'ENTREE_ZONE_INTERDITE': {
      const zone = str(evidence, 'geofenceName');
      const depth = num(evidence, 'depthInsideM');
      if (zone === null) return null;

      return depth === null
        ? `entré dans « ${zone} »`
        : `${formatDistance(depth)} à l’intérieur de « ${zone} »`;
    }

    /*
     * `DEVIATION_ITINERAIRE` n'a pas de règle : le type existe dans
     * l'énumération, mais rien ne l'écrit (note de la phase 5 — aucun itinéraire
     * assigné dans le modèle). Aucune phrase n'est donc inventée pour lui.
     */
    default:
      return null;
  }
}
