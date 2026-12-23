'use client';

import { cn } from '../../lib/cn';
import { SPEEDS, progress } from '../../lib/history/replay';
import type { Frame, Track } from '../../lib/history/replay';
import { useHistoryUi } from '../../lib/history/store';
import { formatAge, formatClock, formatDay, formatSpeed } from '../../lib/format';
import { Button } from '../ui/button';

/**
 * Commandes de rejeu (TASKS.md 7.10, PRD.md §2 F3).
 *
 * Play/pause, vitesse ×1 à ×60, curseur temporel : les trois que le PRD nomme,
 * et rien de plus. Le curseur est un `<input type="range">` — pas une barre
 * dessinée à la main — parce que c'est le seul moyen d'être **atteignable au
 * clavier** sans réécrire le comportement des flèches, de Début et de Fin
 * (PRD.md §5).
 *
 * L'écran dit toujours **quel instant** il montre, en clair : un rejeu sans
 * horodatage lisible ne se raccroche à rien — ni à un journal, ni à une alerte,
 * ni à un message. C'est la lecture littérale de « ne jamais afficher une donnée
 * sans son âge », transposée au passé.
 */
export function ReplayBar({ track, frame }: { track: Track; frame: Frame }) {
  const playing = useHistoryUi((state) => state.playing);
  const speed = useHistoryUi((state) => state.speed);
  const toggle = useHistoryUi((state) => state.toggle);
  const setSpeed = useHistoryUi((state) => state.setSpeed);
  const seek = useHistoryUi((state) => state.seek);

  const ratio = progress(frame.atMs, track.startMs, track.endMs);
  const spanMs = track.endMs - track.startMs;

  return (
    <div className="shrink-0 space-y-2 border-t border-line px-3 py-2">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="primary" size="sm" onClick={toggle} aria-pressed={playing}>
          {playing ? 'Pause' : 'Lecture'}
        </Button>

        <div className="flex items-center gap-1">
          <span className="mr-1 text-[11px] uppercase tracking-wide text-ink-faint">Vitesse</span>
          {SPEEDS.map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={speed === value}
              onClick={() => {
                setSpeed(value);
              }}
              className={cn(
                'rounded border px-2 py-0.5 text-[11px] tabular-nums transition-colors',
                speed === value
                  ? 'border-accent bg-accent-soft text-ink'
                  : 'border-line text-ink-muted hover:border-line-strong hover:text-ink',
              )}
            >
              ×{value}
            </button>
          ))}
        </div>

        <div className="ml-auto flex items-baseline gap-2">
          <span className="font-mono text-sm tabular-nums text-ink">{formatClock(frame.atMs)}</span>
          <span className="text-[11px] tabular-nums text-ink-faint">{formatDay(frame.atMs)}</span>
        </div>
      </div>

      <input
        type="range"
        min={track.startMs}
        max={track.endMs}
        step={1_000}
        value={frame.atMs}
        onChange={(event) => {
          seek(Number(event.target.value));
        }}
        aria-label="Curseur temporel"
        aria-valuetext={`${formatClock(frame.atMs)}, ${Math.round(ratio * 100)} %`}
        className="w-full accent-accent"
      />

      <div className="flex flex-wrap items-baseline justify-between gap-2 text-[11px] text-ink-faint">
        <span className="tabular-nums">
          {formatClock(track.startMs)} → {formatClock(track.endMs)} · {formatAge(spanMs)} de trace
        </span>

        <span className="flex items-center gap-2">
          <span className="tabular-nums">{formatSpeed(frame.speedKmh)}</span>

          {frame.holding ? (
            /*
             * La position n'est pas interpolée : elle est **maintenue** faute de
             * trame. Le dire est le cœur de l'honnêteté de cet écran — un
             * marqueur qui glisserait à travers une coupure de liaison montrerait
             * une trajectoire que personne n'a mesurée.
             */
            <span className="rounded border border-warn/60 px-1.5 text-warn">
              position figée · dernière trame il y a {formatAge(frame.ageMs)}
            </span>
          ) : null}
        </span>
      </div>
    </div>
  );
}
