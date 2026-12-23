// Diffusion des alertes, vue par ceux qui les produisent (TASKS.md 5.6).
//
// ## Pourquoi une indirection plutôt qu'une référence au serveur
//
// Le nœud est un ordre de construction : l'application Express est créée
// **avant** le serveur HTTP, qui est créé avant le serveur Socket.IO. Or le
// routeur des alertes, monté dans l'application, doit émettre `alert:update`
// quand un opérateur acquitte. Lui passer le serveur temps réel exigerait qu'il
// existe déjà : le cycle est inévitable.
//
// Ce publieur le tranche. Il est créé en premier, distribué à qui produit des
// alertes — routeur REST et moteur de règles — puis **branché** sur le serveur
// temps réel une fois celui-ci monté. Avant le branchement, et après la
// fermeture, il ne fait rien : c'est le comportement voulu, une alerte
// enregistrée pendant le démarrage ne doit pas faire échouer la requête qui l'a
// produite. Elle reste en base, et la console la verra à son prochain
// `GET /alerts`.
//
// ## Le cloisonnement est décidé ici, une fois
//
// Une alerte appartient à l'unité de son véhicule. `roomsForUnit` traduit cela
// en rooms — `global` et `unit:<id>` — exactement comme pour les positions. Les
// deux producteurs passent par cette fonction et n'ont jamais à nommer une
// room : c'est ce qui garantit qu'une alerte de l'unité A n'atteint pas un
// poste de l'unité B (SECURITY.md §3, TASKS.md 2.7).

import type { AlertEvent, AlertStatusEvent } from '@sentinel/shared';

import { toAlertView } from '../modules/alerts/view';
import type { AlertRow } from '../modules/alerts/repository';
import { roomsForUnit } from './rooms';

/** Ce que le publieur attend du serveur temps réel. */
export type AlertSink = {
  emitAlert(rooms: string[], event: AlertEvent): void;
  emitAlertUpdate(rooms: string[], event: AlertStatusEvent): void;
};

export type AlertPublisher = {
  /** Une alerte vient de s'ouvrir. */
  opened(unitId: string, alert: AlertRow): void;
  /** Une alerte vient de changer d'état : acquittement ou clôture. */
  changed(unitId: string, alert: AlertRow): void;
  /** Branche le serveur temps réel. Appelé une fois, au démarrage. */
  connect(sink: AlertSink): void;
  /** Débranche : les émissions suivantes ne font plus rien. */
  disconnect(): void;
};

export type PublisherOptions = {
  now?: () => Date;
};

export function createAlertPublisher(options: PublisherOptions = {}): AlertPublisher {
  const now = options.now ?? ((): Date => new Date());

  let sink: AlertSink | null = null;

  return {
    opened(unitId: string, alert: AlertRow): void {
      sink?.emitAlert(roomsForUnit(unitId), {
        at: now().toISOString(),
        alert: toAlertView(alert),
      });
    },

    changed(unitId: string, alert: AlertRow): void {
      sink?.emitAlertUpdate(roomsForUnit(unitId), {
        at: now().toISOString(),
        id: alert.id,
        vehicleId: alert.vehicleId,
        status: alert.status,
        ackById: alert.ackById,
        ackAt: alert.ackAt?.toISOString() ?? null,
        resolvedAt: alert.resolvedAt?.toISOString() ?? null,
        resolution: alert.resolution,
      });
    },

    connect(next: AlertSink): void {
      sink = next;
    },

    disconnect(): void {
      sink = null;
    },
  };
}
