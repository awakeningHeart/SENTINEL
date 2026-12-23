import type { AlertStatusEvent, AlertView, AlertsPage } from '@sentinel/shared';

import { ALERTS_PAGE_SIZE } from './filters';

/**
 * Entretien de la liste des alertes **à traiter** depuis le fil temps réel
 * (TASKS.md 7.8).
 *
 * Ces deux fonctions ne valent que pour la page `ACTIVE_ONLY` : c'est la seule
 * que le pont tient à jour trait pour trait. Les listes filtrées de la console
 * sont **invalidées** et rechargées, parce que le filtre est appliqué par le
 * serveur et que le réimplémenter ici en ferait une seconde vérité — celle qui
 * finirait par diverger, sur le cas exact qu'on n'aurait pas prévu. Les alertes
 * sont rares par construction (l'anti-rebond de la phase 5 y veille) : une
 * requête de cinquante lignes à chaque événement ne coûte rien.
 */

/**
 * Insère une alerte qui vient d'être ouverte.
 *
 * Idempotent : une même alerte reçue deux fois — redélivrance du socket,
 * rechargement croisé — remplace la précédente au lieu de la doubler. Le
 * doublon serait particulièrement fâcheux ici : il ferait sonner deux fois et
 * compterait deux incidents là où il n'y en a qu'un.
 *
 * Le rang est donné par `triggeredAt`, **jamais par l'ordre d'arrivée** : un lot
 * différé (scénario `rafale-differee`) fait remonter des faits antérieurs à ce
 * qui est déjà affiché, et les poser en tête de liste les présenterait comme
 * les plus récents.
 */
export function applyNewAlert(
  page: AlertsPage,
  alert: AlertView,
  limit = ALERTS_PAGE_SIZE,
): AlertsPage {
  // La page ne contient que ce qui est à traiter : une alerte déjà acquittée —
  // reçue en retard, par exemple — n'y a pas sa place.
  if (alert.status !== 'ACTIVE') return page;

  const others = page.alerts.filter((candidate) => candidate.id !== alert.id);
  const merged = [...others, alert].sort((a, b) => b.triggeredAt.localeCompare(a.triggeredAt));

  const kept = merged.slice(0, limit);
  const dropped = merged.length > kept.length;

  return {
    alerts: kept,
    /*
     * Le curseur redevient vrai après une coupe.
     *
     * Il dit « il y en a d'autres, plus anciennes que celle-ci » ; laisser
     * `null` après avoir écarté la plus ancienne ferait croire à une liste
     * complète. Sans coupe, celui de la page est conservé tel quel.
     */
    nextCursor: dropped ? (kept.at(-1)?.triggeredAt ?? page.nextCursor) : page.nextCursor,
  };
}

/**
 * Applique un changement d'état.
 *
 * Une alerte qui n'est plus `ACTIVE` **quitte** la liste : c'est ce qui fait
 * disparaître le bandeau quand un opérateur acquitte, y compris depuis un autre
 * poste. C'est le sens même de l'acquittement — « vue et prise en compte » — et
 * la raison pour laquelle le bandeau n'a pas besoin d'un bouton « masquer »
 * pour ceux qui ont le droit d'acquitter.
 *
 * Une alerte inconnue de la page laisse tout en place : la page est plafonnée à
 * cinquante lignes et l'événement peut porter sur une alerte plus ancienne,
 * jamais chargée ici.
 */
export function applyStatusChange(page: AlertsPage, event: AlertStatusEvent): AlertsPage {
  const known = page.alerts.some((alert) => alert.id === event.id);
  if (!known) return page;

  if (event.status !== 'ACTIVE') {
    return { ...page, alerts: page.alerts.filter((alert) => alert.id !== event.id) };
  }

  return {
    ...page,
    alerts: page.alerts.map((alert) =>
      alert.id === event.id
        ? {
            ...alert,
            status: event.status,
            ackById: event.ackById,
            ackAt: event.ackAt,
            resolvedAt: event.resolvedAt,
            resolution: event.resolution,
          }
        : alert,
    ),
  };
}

/**
 * Le changement d'état d'une alerte, dans la forme que le fil aurait envoyée.
 *
 * Une écriture faite depuis ce poste rend l'alerte modifiée ; la traduire en
 * événement fait suivre à la réponse **le même chemin** que celui d'un
 * acquittement venu d'un collègue. Sans cela il y aurait deux façons de retirer
 * une alerte de la liste, dont l'une ne serait éprouvée qu'à moitié.
 *
 * L'instant est celui du poste : cet événement ne quitte pas le navigateur et
 * `applyStatusChange` ne le lit pas — il n'est là que pour honorer la forme.
 */
export function statusEventOf(alert: AlertView, at: string): AlertStatusEvent {
  return {
    at,
    id: alert.id,
    vehicleId: alert.vehicleId,
    status: alert.status,
    ackById: alert.ackById,
    ackAt: alert.ackAt,
    resolvedAt: alert.resolvedAt,
    resolution: alert.resolution,
  };
}
