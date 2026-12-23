'use client';

import { can } from '@sentinel/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect } from 'react';

import { callSignOf, explain } from '../../lib/alerts/context';
import { ACTIVE_ONLY, mostUrgent } from '../../lib/alerts/filters';
import { useAlertUi } from '../../lib/alerts/store';
import { alertKeys, fetchAlerts } from '../../lib/api/alerts';
import { formatAge } from '../../lib/format';
import { useNow } from '../../lib/hooks/use-now';
import { ALERT_TYPE_LABELS } from '../../lib/labels';
import { useApiClient, useSession } from '../session-provider';
import { Button } from '../ui/button';
import { SeverityBadge } from '../ui/severity-badge';
import { useAlertActions } from './use-alert-actions';

/**
 * Bandeau d'alertes (TASKS.md 7.8, PRD.md §2 F5 : « bandeau + son au PC »).
 *
 * Il vit dans le cadre de l'application et non dans une page : une alerte doit
 * atteindre l'opérateur **quel que soit l'écran** qu'il regarde — c'est
 * exactement la situation où il ne regarde pas la console.
 *
 * **Une seule alerte y est montrée**, la plus urgente, et le nombre dit s'il y
 * en a d'autres. Un bandeau qui empilerait dix lignes mangerait la carte, que
 * PRD.md §5 veut dominante ; et la conduite à tenir se décide sur la plus
 * urgente, pas sur la liste.
 *
 * Il partage l'**entrée de cache** de la console (`ACTIVE_ONLY`) : une seule
 * requête, une seule liste, tenue à jour par le fil temps réel. Deux requêtes
 * auraient fini par afficher deux comptes différents sur le même écran.
 */
export function AlertBanner() {
  const client = useApiClient();
  const user = useSession((state) => state.user);
  const pathname = usePathname();
  const now = useNow();

  const muted = useAlertUi((state) => state.muted);
  const sound = useAlertUi((state) => state.sound);
  const hiddenThrough = useAlertUi((state) => state.hiddenThrough);
  const hideBanner = useAlertUi((state) => state.hideBanner);
  const restore = useAlertUi((state) => state.restore);

  const { acknowledge } = useAlertActions();

  useEffect(() => {
    // Le réglage du son est un choix de poste : il survit au rechargement.
    restore();
  }, [restore]);

  const mayRead = user !== null && can(user, 'read', 'alert');

  const alerts = useQuery({
    queryKey: alertKeys.list(ACTIVE_ONLY),
    queryFn: ({ signal }) => fetchAlerts(client, ACTIVE_ONLY, signal),
    enabled: mayRead,
  });

  const active = alerts.data?.alerts ?? [];
  const urgent = mostUrgent(active);

  // Sur la console elle-même, le bandeau ferait double emploi avec la liste
  // qu'il surplombe.
  if (!mayRead || pathname.startsWith('/alerts')) return null;
  if (urgent === null) return null;

  // Masqué **jusqu'à une alerte plus récente** : une console mise en veille
  // d'un clic le matin ne doit pas le rester pour la journée.
  if (hiddenThrough !== null && urgent.triggeredAt <= hiddenThrough) return null;

  const callSign = callSignOf(urgent);
  const reason = explain(urgent);
  const others = active.length - 1;

  return (
    <div
      // `alert` et non `status` : ce bandeau interrompt, c'est sa raison d'être
      // (PRD.md §2 F5). Un lecteur d'écran l'annonce sans attendre.
      role="alert"
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-alert/50 bg-alert/10 px-3 py-1.5"
    >
      <SeverityBadge severity={urgent.severity} />

      <span className="text-sm text-ink">
        {ALERT_TYPE_LABELS[urgent.type]}
        {callSign === null ? null : <span className="font-mono text-ink-muted"> · {callSign}</span>}
      </span>

      {reason === null ? null : <span className="text-xs text-ink-muted">{reason}</span>}

      <span className="text-[11px] tabular-nums text-ink-faint">
        il y a {formatAge(Math.max(0, now - Date.parse(urgent.triggeredAt)))}
      </span>

      {others > 0 ? (
        <span className="text-[11px] text-ink-faint">
          + {others === 1 ? '1 autre alerte' : `${others} autres alertes`}
        </span>
      ) : null}

      {muted ? (
        <span className="text-[11px] text-ink-faint">son coupé</span>
      ) : sound === 'bloque' ? (
        // Le navigateur n'autorise pas encore le son : le dire, sinon
        // l'opérateur croit veiller à l'oreille alors que rien ne sonnera.
        <span className="text-[11px] text-warn">son bloqué par le navigateur</span>
      ) : null}

      <div className="ml-auto flex items-center gap-1.5">
        {user !== null && can(user, 'ack', 'alert') ? (
          <Button
            size="sm"
            variant="secondary"
            disabled={acknowledge.isPending}
            onClick={() => {
              acknowledge.mutate(urgent.id);
            }}
          >
            Acquitter
          </Button>
        ) : null}

        <Link
          href="/alerts"
          className="rounded border border-line bg-elevated px-2.5 py-1 text-xs text-ink hover:border-line-strong"
        >
          Console
        </Link>

        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            hideBanner(urgent.triggeredAt);
          }}
        >
          Masquer
        </Button>
      </div>
    </div>
  );
}
