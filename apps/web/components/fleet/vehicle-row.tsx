'use client';

import type { FleetVehicle } from '@sentinel/shared';

import { cn } from '../../lib/cn';
import { formatAge, formatHeading, formatSpeed } from '../../lib/format';
import { VEHICLE_TYPE_LABELS } from '../../lib/labels';
import { ageAt, statusAt } from '../../lib/map/status';
import { StatusBadge } from '../ui/status-badge';

/**
 * Une ligne de la liste de flotte.
 *
 * Un `<button>` et non un `<div>` cliquable : la sélection doit être atteignable
 * au clavier, s'annoncer comme actionnable, et répondre à la barre d'espace
 * comme à la touche Entrée — trois choses qu'un `onClick` sur une division ne
 * donne pas (PRD.md §5).
 *
 * Le statut est **recalculé** ici comme sur la carte : afficher
 * `vehicle.status`, figé à la génération de l'instantané, ferait diverger la
 * liste et les marqueurs au bout de cinq minutes.
 */
export function VehicleRow({
  vehicle,
  elapsedMs,
  selected,
  onSelect,
}: {
  vehicle: FleetVehicle;
  elapsedMs: number;
  selected: boolean;
  onSelect: () => void;
}) {
  const status = statusAt(vehicle, elapsedMs);
  const age = ageAt(vehicle, elapsedMs);
  const position = vehicle.lastPosition;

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
        <span className="truncate font-mono text-sm text-ink">{vehicle.callSign}</span>
        {/* Aucune donnée sans son âge (PRD.md §5). « jamais vu » plutôt qu'un
            tiret : l'absence de trame est une information, pas un trou. */}
        <span className="shrink-0 text-xs tabular-nums text-ink-muted">
          {age === null ? 'jamais vu' : formatAge(age)}
        </span>
      </span>

      <span className="mt-0.5 flex items-center justify-between gap-2">
        <StatusBadge status={status} className="text-ink-muted" />
        <span className="shrink-0 text-[11px] text-ink-faint">
          {VEHICLE_TYPE_LABELS[vehicle.type]}
        </span>
      </span>

      {position === null ? null : (
        <span className="mt-0.5 block font-mono text-[11px] text-ink-faint">
          {formatSpeed(position.speedKmh)} · {formatHeading(position.headingDeg)}
        </span>
      )}
    </button>
  );
}
