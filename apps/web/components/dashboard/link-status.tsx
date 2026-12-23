'use client';

import type { FleetOverview } from '../../lib/fleet/overview';
import { formatAge } from '../../lib/format';
import { useRealtime } from '../../lib/realtime/store';
import { Card, CardHeader } from '../ui/card';
import { Icon } from '../ui/icon';
import type { IconName } from '../ui/icon';
import { SignalBars } from '../ui/signal-bars';

type Tone = 'ok' | 'warn' | 'alert' | 'idle';

type Channel = {
  readonly icon: IconName;
  readonly label: string;
  readonly state: string;
  readonly tone: Tone;
  readonly bars: number;
};

const TONE_TEXT: Record<Tone, string> = {
  ok: 'text-accent-hi',
  warn: 'text-warn',
  alert: 'text-alert',
  idle: 'text-ink-muted',
};

/** Au-delà de ce délai sans trame, une flotte silencieuse n'est plus normale. */
const QUIET_AFTER_MS = 5 * 60 * 1_000;

/**
 * Statut des liaisons (design SITAC v2, § 9).
 *
 * La maquette listait GPS, radio tactique, satellite et réseau mobile
 * militaire, tous « opérationnels » en dur. Aucun de ces quatre liens n'existe
 * dans SENTINEL : le terminal parle à l'ingestion en HTTP, et le poste à l'API
 * en HTTP et Socket.IO. Afficher « SATELLITE : OPÉRATIONNEL » sur un système
 * qui n'a pas de liaison satellite serait exactement le genre de voyant qu'on
 * finit par croire.
 *
 * Les trois canaux affichés sont ceux que le système possède, et chacun est
 * mesuré : le fil temps réel (état de la socket), la remontée des terminaux
 * (fraîcheur de la trame la plus récente) et la couverture de la flotte
 * (combien de véhicules répondent). Ensemble, ils répondent à la seule question
 * qui compte devant cet écran : ce que je vois est-il à jour ?
 */
export function LinkStatusPanel({ overview }: { overview: FleetOverview }) {
  const status = useRealtime((state) => state.status);
  const lastEventAt = useRealtime((state) => state.lastEventAt);

  const realtime: Channel =
    status === 'connecte'
      ? {
          icon: 'radio',
          label: 'FIL TEMPS RÉEL',
          state: 'ÉTABLI',
          tone: 'ok',
          bars: 4,
        }
      : status === 'reconnexion' || status === 'connexion'
        ? {
            icon: 'radio',
            label: 'FIL TEMPS RÉEL',
            state: status === 'connexion' ? 'CONNEXION' : 'REPRISE',
            tone: 'warn',
            bars: 2,
          }
        : {
            icon: 'radio',
            label: 'FIL TEMPS RÉEL',
            state: status === 'refuse' ? 'REFUSÉ' : 'INACTIF',
            tone: status === 'refuse' ? 'alert' : 'idle',
            bars: status === 'refuse' ? 1 : 0,
          };

  const freshest = overview.freshestAgeMs;
  const ingest: Channel = {
    icon: 'satellite',
    label: 'REMONTÉE TERMINAUX',
    state: freshest === null ? 'AUCUNE TRAME' : formatAge(freshest).toUpperCase(),
    tone: freshest === null ? 'alert' : freshest > QUIET_AFTER_MS ? 'warn' : 'ok',
    bars: freshest === null ? 0 : freshest > QUIET_AFTER_MS ? 2 : 4,
  };

  // Couverture : la part de la flotte dont la liaison est bonne. C'est
  // l'équivalent honnête de la « couverture GPS » de la maquette — nous ne
  // mesurons pas la qualité du signal satellite d'un boîtier, nous savons
  // seulement s'il parle.
  const ratio = overview.tracked === 0 ? 0 : overview.online / overview.tracked;
  const coverage: Channel = {
    icon: 'gps',
    label: 'COUVERTURE FLOTTE',
    state: overview.tracked === 0 ? '—' : `${overview.online}/${overview.tracked}`,
    tone: overview.tracked === 0 ? 'idle' : ratio >= 0.8 ? 'ok' : ratio >= 0.5 ? 'warn' : 'alert',
    bars: overview.tracked === 0 ? 0 : Math.max(1, Math.round(ratio * 4)),
  };

  const channels = [realtime, ingest, coverage];

  return (
    <Card className="flex-none">
      <CardHeader
        title="STATUT DES LIAISONS"
        icon={<Icon name="network" size={16} className="text-khaki" strokeWidth={1.8} />}
        action={
          lastEventAt === null ? null : (
            <span className="font-mono text-[11px] text-ink-faint">
              dernier événement il y a {formatAge(Math.max(0, Date.now() - lastEventAt))}
            </span>
          )
        }
      />

      <ul className="py-0.5">
        {channels.map((channel) => (
          <li
            key={channel.label}
            className="flex items-center gap-2.5 border-b border-divider px-3 py-1.5 text-[13.5px] tracking-[.8px] last:border-b-0"
          >
            <Icon name={channel.icon} size={17} className="text-khaki" />
            {channel.label}
            <span
              className={`ml-auto text-[12px] font-semibold tracking-[1.2px] ${TONE_TEXT[channel.tone]}`}
            >
              {channel.state}
            </span>
            <SignalBars
              filled={channel.bars}
              tone={channel.tone}
              label={`${channel.label} : ${channel.state}`}
            />
          </li>
        ))}
      </ul>
    </Card>
  );
}
