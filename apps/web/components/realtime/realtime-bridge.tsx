'use client';

import { can } from '@sentinel/shared';
import type {
  AlertStatusEvent,
  AlertView,
  AlertsPage,
  FleetSnapshot,
  PositionBatch,
  SyncResponse,
} from '@sentinel/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';

import { sharedChime } from '../../lib/alerts/chime';
import { ACTIVE_ONLY } from '../../lib/alerts/filters';
import { applyNewAlert, applyStatusChange } from '../../lib/alerts/merge';
import { useAlertUi } from '../../lib/alerts/store';
import { alertKeys, isActiveListKey } from '../../lib/api/alerts';
import { fleetKeys } from '../../lib/api/fleet';
import { env } from '../../lib/env';
import { RealtimeLink } from '../../lib/realtime/client';
import { applyPositionBatch } from '../../lib/realtime/merge';
import { useRealtime } from '../../lib/realtime/store';
import { useSession, useVault } from '../session-provider';

/**
 * Branche le fil temps réel sur le cache de requêtes (TASKS.md 7.6, alertes en 7.8).
 *
 * N'affiche rien, et c'est le point de conception : la carte, le panneau, la
 * fiche et la console lisent le cache et ne savent rien du socket. Le fil se
 * contente de **réécrire ce que le serveur aurait rendu** — d'où le fait
 * qu'aucun écran n'ait eu à changer pour devenir temps réel.
 *
 * Il porte une exception, et une seule : le **son** des alertes urgentes. Il ne
 * s'affiche pas, il ne peut donc pas être rendu par un composant ; et il
 * appartient à l'arrivée de l'alerte, pas à sa présence dans une liste — une
 * console ouverte sur dix alertes urgentes ne doit pas sonner dix fois, ni
 * sonner à nouveau parce qu'on a changé d'écran.
 */
export function RealtimeBridge() {
  const status = useSession((state) => state.status);
  const user = useSession((state) => state.user);
  const signalLost = useSession((state) => state.signalLost);
  const vault = useVault();
  const queryClient = useQueryClient();

  /** Véhicules inconnus pour lesquels un rechargement a déjà été demandé. */
  const asked = useRef(new Set<string>());

  /*
   * Le rôle décide de l'ouverture du lien.
   *
   * L'`ANALYSTE` n'a pas le temps réel (PRD.md §1) : le serveur refuserait son
   * handshake par `FORBIDDEN`, et ouvrir un socket pour se le faire fermer
   * remplirait le journal sans rien apporter. Ce n'est pas un contrôle
   * d'accès — le serveur reste seul juge — mais l'application du même
   * raisonnement qu'en navigation : ne pas ouvrir une porte qui répondra non.
   */
  const allowed = status === 'active' && user !== null && can(user, 'read', 'position');

  useEffect(() => {
    if (!allowed) {
      useRealtime.getState().reset();
      return;
    }

    const seen = asked.current;

    /**
     * Applique un lot au cache, et signale les véhicules qu'il ne connaît pas.
     *
     * Rien à faire tant que l'instantané n'a pas été chargé : le fil ne porte
     * pas le répertoire de la flotte, seulement des déplacements.
     */
    const merge = (at: string, positions: PositionBatch['positions']): void => {
      const current = queryClient.getQueryData<FleetSnapshot>(fleetKeys.snapshot());
      if (current === undefined) return;

      const { snapshot, unknown } = applyPositionBatch(current, at, positions);
      queryClient.setQueryData(fleetKeys.snapshot(), snapshot);

      // Un véhicule mis en service pendant la session : seul l'instantané
      // complet porte son indicatif, son type et son unité. Une seule demande
      // par identifiant, sans quoi un véhicule durablement absent ferait
      // recharger la flotte à chaque lot.
      const fresh = unknown.filter((vehicleId) => !seen.has(vehicleId));
      if (fresh.length === 0) return;

      for (const vehicleId of fresh) seen.add(vehicleId);
      void queryClient.invalidateQueries({ queryKey: fleetKeys.snapshot() });
    };

    // Le carillon de l'onglet, partagé avec la console : elle affiche son état
    // et permet de l'éprouver, il ne peut donc pas y en avoir deux.
    const chime = sharedChime();

    /** Clé de la liste « à traiter », partagée avec le bandeau et la console. */
    const activeKey = alertKeys.list(ACTIVE_ONLY);

    /**
     * Range une alerte dans le cache, et recharge ce qui ne peut pas l'être.
     *
     * La liste « à traiter » est mise à jour **trait pour trait** : c'est elle
     * que le bandeau lit, et attendre un aller-retour pour afficher une entrée
     * en zone interdite serait perdre le temps qu'on cherche à gagner. Les
     * listes filtrées de la console sont **invalidées** : le filtre est appliqué
     * par le serveur, et le réimplémenter ici en ferait une seconde vérité.
     */
    const store = (apply: (page: AlertsPage) => AlertsPage): void => {
      const current = queryClient.getQueryData<AlertsPage>(activeKey);

      // Jamais chargée : rien à fusionner, et la marquer périmée suffit — elle
      // sera demandée au premier écran qui en a besoin.
      if (current === undefined) void queryClient.invalidateQueries({ queryKey: activeKey });
      else queryClient.setQueryData(activeKey, apply(current));

      void queryClient.invalidateQueries({
        queryKey: alertKeys.lists(),
        predicate: (query) => !isActiveListKey(query.queryKey),
      });
    };

    const announce = (alert: AlertView): void => {
      const ui = useAlertUi.getState();

      // Le son est réservé à l'urgence (TASKS.md 7.8). Une console qui sonne
      // pour une batterie faible est une console dont on coupe le son, après
      // quoi l'entrée en zone interdite passe inaperçue.
      if (alert.severity !== 'URGENTE' || ui.muted) return;

      void chime.play().then(
        (state) => {
          // Le refus du navigateur est retenu : le bandeau peut alors dire que
          // le son est bloqué, au lieu de laisser croire à une veille sonore.
          ui.noteSound(state);
        },
        () => {
          ui.noteSound('indisponible');
        },
      );
    };

    const link = new RealtimeLink({
      url: env.NEXT_PUBLIC_SOCKET_URL,
      token: () => vault.token(),
      handlers: {
        onStatus: (next, error) => {
          useRealtime.getState().setStatus(next, error ?? null);
        },

        onBatch: (batch) => {
          useRealtime.getState().noteEvent();
          merge(batch.at, batch.positions);
        },

        onSync: (response: SyncResponse) => {
          const realtime = useRealtime.getState();
          realtime.noteEvent();
          realtime.noteSync(response.status);

          if (response.status === 'ok') {
            merge(response.at, response.positions);
            return;
          }

          if (response.status === 'too-old') {
            // La coupure a dépassé la fenêtre de rattrapage : l'instantané
            // complet coûte une requête de deux cents lignes, un parcours
            // d'historique coûterait bien plus.
            void queryClient.invalidateQueries({ queryKey: fleetKeys.snapshot() });
          }

          // `invalid` est un défaut du client, pas une situation à rattraper :
          // il est retenu dans le magasin, où le diagnostic peut le lire.
        },

        onAlert: (event) => {
          store((page) => applyNewAlert(page, event.alert));
          announce(event.alert);
        },

        onAlertStatus: (event: AlertStatusEvent) => {
          // Acquittée ou close, ici ou depuis un autre poste : elle quitte la
          // liste à traiter, donc le bandeau. C'est le sens de l'acquittement.
          store((page) => applyStatusChange(page, event));
        },

        onSessionLost: signalLost,
      },
    });

    link.start();

    return () => {
      link.stop();
      useRealtime.getState().reset();
    };
  }, [allowed, queryClient, signalLost, vault]);

  return null;
}
