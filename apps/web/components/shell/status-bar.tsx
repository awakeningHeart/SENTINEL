'use client';

import { can } from '@sentinel/shared';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';

import { ACTIVE_ONLY, mostUrgent } from '../../lib/alerts/filters';
import { alertKeys, fetchAlerts } from '../../lib/api/alerts';
import { fetchFleetSnapshot, fleetKeys } from '../../lib/api/fleet';
import { overviewOf } from '../../lib/fleet/overview';
import { formatAge } from '../../lib/format';
import { useElapsed } from '../../lib/hooks/use-elapsed';
import { useRealtime } from '../../lib/realtime/store';
import type { LinkStatus } from '../../lib/realtime/store';
import { useApiClient, useSession } from '../session-provider';
import { Icon } from '../ui/icon';
import type { IconName } from '../ui/icon';

type Cell = {
  readonly icon: IconName;
  readonly label: string;
  readonly value: string;
  /** Classe de couleur de la valeur — jamais seule porteuse du sens. */
  readonly tone: string;
  readonly iconTone: string;
};

const LINK_TEXT: Record<LinkStatus, string> = {
  connecte: 'ÉTABLIE',
  connexion: 'EN COURS',
  reconnexion: 'INTERROMPUE',
  refuse: 'REFUSÉE',
  inactif: 'HORS LIGNE',
};

/**
 * Barre d'état du pied d'écran (design SITAC v2, § Barre d'état).
 *
 * Cinq cellules, et c'est ici que la maquette a été le plus retouchée. Elle
 * affichait la météo, un « niveau de menace » et une « prochaine synchro » —
 * trois valeurs qu'aucune donnée du système ne produit. Les recopier en dur
 * aurait donné un écran qui a l'air de savoir : un opérateur ne distingue pas,
 * du premier coup d'œil, un chiffre mesuré d'un chiffre décoratif, et c'est
 * exactement ce qu'un poste de commandement ne peut pas se permettre
 * (ne rien inventer qui ne soit au PRD).
 *
 * Les cinq cellules retenues répondent chacune à une question qu'on se pose
 * devant cet écran, et chacune est mesurée : combien de véhicules répondent,
 * combien d'alertes attendent, le lien est-il vivant, la flotte parle-t-elle
 * encore, et depuis quand cet écran n'a-t-il pas été rafraîchi. Les deux
 * dernières se ressemblent et disent deux choses différentes : « personne n'a
 * émis depuis dix minutes » est une information sur la flotte, « ce relevé date
 * de dix minutes » en est une sur le poste.
 */
export function StatusBar() {
  const client = useApiClient();
  const user = useSession((state) => state.user);
  const link = useRealtime((state) => state.status);

  const mayReadPositions = user !== null && can(user, 'read', 'position');
  const mayReadAlerts = user !== null && can(user, 'read', 'alert');

  const snapshot = useQuery({
    queryKey: fleetKeys.snapshot(),
    queryFn: ({ signal }) => fetchFleetSnapshot(client, signal),
    enabled: mayReadPositions,
  });

  const alerts = useQuery({
    queryKey: alertKeys.list(ACTIVE_ONLY),
    queryFn: ({ signal }) => fetchAlerts(client, ACTIVE_ONLY, signal),
    enabled: mayReadAlerts,
  });

  const elapsed = useElapsed(snapshot.dataUpdatedAt);

  const overview = useMemo(
    () => overviewOf(snapshot.data?.vehicles ?? [], elapsed),
    [snapshot.data, elapsed],
  );

  const open = alerts.data?.alerts ?? [];
  // `URGENTE` est le sommet de l'échelle (`SEVERITIES`) : au-dessous, l'ambre
  // suffit — le rouge du pied d'écran doit vouloir dire « maintenant ».
  const urgent = mostUrgent(open)?.severity === 'URGENTE';

  const cells: readonly Cell[] = [
    {
      icon: 'fleet',
      label: 'VÉHICULES SUIVIS',
      value: snapshot.data === undefined ? '—' : `${overview.online}/${overview.tracked}`,
      tone: 'text-ink',
      iconTone: 'text-ok',
    },
    {
      icon: 'alerts',
      label: 'ALERTES OUVERTES',
      value: mayReadAlerts ? String(open.length) : '—',
      tone: open.length === 0 ? 'text-ink' : urgent ? 'text-alert' : 'text-warn',
      iconTone: open.length === 0 ? 'text-ok' : urgent ? 'text-alert' : 'text-warn',
    },
    {
      icon: 'radio',
      label: 'LIAISON TEMPS RÉEL',
      value: LINK_TEXT[link],
      tone: link === 'connecte' ? 'text-accent-hi' : link === 'refuse' ? 'text-alert' : 'text-warn',
      iconTone: link === 'connecte' ? 'text-ok' : link === 'refuse' ? 'text-alert' : 'text-warn',
    },
    {
      icon: 'gps',
      label: 'DERNIÈRE TRAME',
      value: overview.freshestAgeMs === null ? '—' : formatAge(overview.freshestAgeMs),
      tone: 'text-ink',
      iconTone: 'text-khaki',
    },
    {
      icon: 'sync',
      label: 'RELEVÉ FLOTTE',
      value: snapshot.data === undefined ? '—' : formatAge(elapsed),
      tone: 'text-ink',
      iconTone: 'text-khaki',
    },
  ];

  return (
    <footer className="grid grid-cols-5 overflow-hidden rounded-lg border border-line bg-surface">
      {cells.map((cell) => (
        <div
          key={cell.label}
          className="flex items-center gap-[11px] border-r border-line px-4 last:border-r-0"
        >
          <Icon name={cell.icon} size={22} className={cell.iconTone} />
          <span className="leading-[1.2]">
            <span className="block text-[11.5px] tracking-[1.5px] text-ink-muted">
              {cell.label}
            </span>
            <span className={`block text-[15px] font-semibold tracking-[1px] ${cell.tone}`}>
              {cell.value}
            </span>
          </span>
        </div>
      ))}
    </footer>
  );
}
