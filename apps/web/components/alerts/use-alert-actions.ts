'use client';

import type { AlertView, AlertsPage } from '@sentinel/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import { ACTIVE_ONLY } from '../../lib/alerts/filters';
import { applyStatusChange, statusEventOf } from '../../lib/alerts/merge';
import { alertKeys, isActiveListKey } from '../../lib/api/alerts';
import { ackAlert, resolveAlert } from '../../lib/api/alerts';
import { useApiClient } from '../session-provider';

/**
 * Acquitter et clore, depuis n'importe quel écran (TASKS.md 7.8).
 *
 * Un crochet plutôt que deux mutations recopiées : le bandeau acquitte et la
 * console acquitte, et c'est le même geste. Ce qui suit l'écriture — retirer
 * l'alerte de la liste à traiter, recharger les listes filtrées — doit surtout
 * être **identique**, sinon le bandeau et la console cesseraient d'être
 * d'accord au premier acquittement fait depuis le mauvais endroit.
 *
 * La réponse du serveur est traduite en événement de fil (`statusEventOf`) et
 * suit exactement le chemin d'un acquittement venu d'un collègue : une seule
 * façon de retirer une alerte de la liste, éprouvée une fois.
 */
export function useAlertActions() {
  const client = useApiClient();
  const queryClient = useQueryClient();

  const settle = (alert: AlertView): void => {
    const key = alertKeys.list(ACTIVE_ONLY);
    const current = queryClient.getQueryData<AlertsPage>(key);

    if (current !== undefined) {
      queryClient.setQueryData(
        key,
        applyStatusChange(current, statusEventOf(alert, new Date().toISOString())),
      );
    }

    // Les listes filtrées sont rechargées : une alerte close entre ou sort de
    // « Résolues » selon le filtre, et c'est le serveur qui en décide.
    void queryClient.invalidateQueries({
      queryKey: alertKeys.lists(),
      predicate: (query) => !isActiveListKey(query.queryKey),
    });
  };

  const acknowledge = useMutation({
    mutationFn: (id: string) => ackAlert(client, id),
    onSuccess: settle,
  });

  const resolve = useMutation({
    mutationFn: ({ id, resolution }: { id: string; resolution: string }) =>
      resolveAlert(client, id, resolution),
    onSuccess: settle,
  });

  return { acknowledge, resolve };
}
