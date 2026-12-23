'use client';

import type { GeofenceView } from '@sentinel/shared';

import { cn } from '../../lib/cn';
import { formatArea } from '../../lib/format';
import { GEOFENCE_KIND_LABELS } from '../../lib/labels';
import { ZONE_COLORS } from '../../lib/map/zones';

/**
 * Une ligne de la liste des zones.
 *
 * Un `<button>` pour la même raison qu'en flotte : la désignation doit être
 * atteignable au clavier et s'annoncer comme actionnable. C'est aussi le seul
 * chemin clavier vers une zone — le tracé, lui, se fait à la souris.
 *
 * L'état inactif est **écrit**, pas seulement dessiné en gris : une zone
 * inactive ne déclenche plus rien, et c'est trop important pour tenir à une
 * nuance de couleur (PRD.md §5).
 */
export function ZoneRow({
  zone,
  selected,
  onSelect,
}: {
  zone: GeofenceView;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={cn(
        'w-full rounded px-2 py-1.5 text-left transition-colors',
        selected ? 'bg-accent-soft ring-1 ring-accent' : 'hover:bg-elevated',
      )}
    >
      <span className="flex items-baseline justify-between gap-2">
        <span className="flex min-w-0 items-baseline gap-1.5">
          <span
            aria-hidden="true"
            className="size-2 shrink-0 translate-y-px rounded-full"
            style={{ backgroundColor: ZONE_COLORS[zone.kind] }}
          />
          <span className="truncate text-sm text-ink">{zone.name}</span>
        </span>

        <span className="shrink-0 font-mono text-[11px] tabular-nums text-ink-faint">
          {formatArea(zone.areaM2)}
        </span>
      </span>

      <span className="mt-0.5 flex items-center justify-between gap-2 text-[11px]">
        <span className="text-ink-muted">{GEOFENCE_KIND_LABELS[zone.kind]}</span>

        {zone.isActive ? (
          // Une zone globale contraint des unités que son lecteur ne voit pas
          // forcément : la mention évite qu'on la prenne pour une zone locale.
          zone.unitId === null ? (
            <span className="shrink-0 text-ink-faint">toute la flotte</span>
          ) : null
        ) : (
          <span className="shrink-0 rounded border border-line px-1 text-ink-faint">inactive</span>
        )}
      </span>
    </button>
  );
}
