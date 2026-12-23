'use client';

import { useEffect, useState } from 'react';

import { cn } from '../../lib/cn';
import { formatAge } from '../../lib/format';
import type { LinkStatus } from '../../lib/realtime/store';
import { useRealtime } from '../../lib/realtime/store';

/**
 * Au-delà, un lien ouvert mais muet cesse d'être rassurant.
 *
 * Deux minutes sans le moindre lot alors que la flotte est censée émettre
 * toutes les dix secondes (PRD.md §4) : quelque chose s'est arrêté en amont —
 * l'ingestion, la base, le service d'écoute. Le lien est vert et pourtant plus
 * rien n'arrive, et c'est précisément la panne qu'un simple témoin de connexion
 * laisse passer.
 */
const STALE_AFTER_MS = 2 * 60_000;

const APPEARANCE: Record<LinkStatus, { readonly label: string; readonly dot: string }> = {
  inactif: { label: 'Temps réel inactif', dot: 'bg-idle' },
  connexion: { label: 'Connexion…', dot: 'bg-warn animate-pulse' },
  connecte: { label: 'Temps réel', dot: 'bg-ok' },
  reconnexion: { label: 'Reconnexion…', dot: 'bg-warn animate-pulse' },
  refuse: { label: 'Temps réel refusé', dot: 'bg-alert' },
};

/**
 * Indicateur de lien et de fraîcheur (TASKS.md 7.6).
 *
 * **Deux informations, pas une.** L'état du lien dit si le poste est branché ;
 * l'âge du dernier lot dit si quelque chose arrive. Les confondre est l'erreur
 * classique : un témoin vert sur un socket ouvert que plus rien n'alimente
 * laisse un opérateur devant une carte figée en toute confiance. C'est aussi la
 * lecture littérale de PRD.md §5 — « ne jamais afficher une donnée sans son
 * âge », y compris quand la donnée est l'absence de données.
 */
export function LinkIndicator() {
  const status = useRealtime((state) => state.status);
  const lastEventAt = useRealtime((state) => state.lastEventAt);

  // Le battement fait vieillir le libellé sans nouvel événement : sans lui,
  // « il y a 3 s » resterait affiché une demi-heure.
  const [, tick] = useState(0);

  useEffect(() => {
    if (status !== 'connecte') return;

    const timer = setInterval(() => {
      tick((value) => value + 1);
    }, 10_000);

    return () => {
      clearInterval(timer);
    };
  }, [status]);

  if (status === 'inactif') return null;

  const { label, dot } = APPEARANCE[status];
  const silenceMs = lastEventAt === null ? null : Math.max(0, Date.now() - lastEventAt);
  const stale = status === 'connecte' && (silenceMs === null || silenceMs > STALE_AFTER_MS);

  const freshness =
    status !== 'connecte'
      ? null
      : silenceMs === null
        ? 'aucun lot reçu'
        : `dernier lot il y a ${formatAge(silenceMs)}`;

  return (
    <div
      className="flex items-center gap-1.5 text-[11px]"
      // Le témoin change sans que personne n'agisse : l'annoncer poliment
      // plutôt que d'interrompre ce que l'opérateur est en train de lire.
      role="status"
      aria-live="polite"
    >
      <span aria-hidden="true" className={cn('size-2 shrink-0 rounded-full', dot)} />

      {/* Le libellé accompagne toujours la pastille : la couleur n'est jamais
          seule à porter l'information (PRD.md §5). */}
      <span className={cn(status === 'refuse' ? 'text-alert' : 'text-ink-muted')}>{label}</span>

      {freshness === null ? null : (
        <span className={cn('tabular-nums', stale ? 'text-warn' : 'text-ink-faint')}>
          · {freshness}
        </span>
      )}
    </div>
  );
}
