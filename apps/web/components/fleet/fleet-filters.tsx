'use client';

import { VEHICLE_STATUSES, VEHICLE_TYPES } from '@sentinel/shared';
import type { VehicleStatus } from '@sentinel/shared';
import { useId } from 'react';

import { cn } from '../../lib/cn';
import { isFiltered } from '../../lib/fleet/filters';
import { useFleetUi } from '../../lib/fleet/store';
import { VEHICLE_TYPE_LABELS } from '../../lib/labels';
import { STATUS_COLORS, STATUS_LABELS } from '../../lib/map/status';
import { Button } from '../ui/button';

/**
 * Pastille de filtre.
 *
 * `aria-pressed` plutôt qu'une simple classe : un bouton actif doit
 * s'entendre, pas seulement se voir. C'est ce qui distingue un filtre d'un
 * bouton d'action pour qui n'a pas l'écran sous les yeux.
 */
function Chip({
  active,
  onClick,
  children,
  dot,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
  dot?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-[11px] transition-colors',
        active
          ? 'border-accent bg-accent-soft text-ink'
          : 'border-line text-ink-muted hover:border-line-strong hover:text-ink',
      )}
    >
      {dot === undefined ? null : (
        <span
          aria-hidden="true"
          className="size-2 shrink-0 rounded-full"
          style={{ backgroundColor: dot }}
        />
      )}
      {children}
    </button>
  );
}

/**
 * Recherche et filtres du panneau flotte (PRD.md §2 F2).
 *
 * Les effectifs affichés à côté de chaque statut portent sur la **flotte
 * entière**, pas sur la liste déjà filtrée : ils servent à retrouver ce qu'on
 * ne voit plus. Des compteurs calculés après filtrage afficheraient zéro
 * partout ailleurs que sur le filtre actif, ce qui n'apprend rien.
 *
 * **Pas de filtre par unité, et c'est un manque assumé.** PRD.md §2 F2 le
 * demande, mais l'instantané ne porte que des `unitId` : aucune route ne rend
 * le nom d'une unité (aucune tâche de la phase 3 n'en prévoit). Une liste
 * d'UUID ne serait pas un filtre, ce serait une énigme. Le mécanisme existe
 * pourtant dans `applyFilters` et il est éprouvé — seul le contrôle attend des
 * noms.
 */
export function FleetFilters({ counts }: { counts: Record<VehicleStatus, number> }) {
  const searchId = useId();
  const filters = useFleetUi((state) => state.filters);
  const setSearch = useFleetUi((state) => state.setSearch);
  const toggleStatus = useFleetUi((state) => state.toggleStatus);
  const toggleType = useFleetUi((state) => state.toggleType);
  const clearFilters = useFleetUi((state) => state.clearFilters);

  return (
    <div className="space-y-2 border-b border-line p-2">
      <div>
        <label htmlFor={searchId} className="sr-only">
          Rechercher un indicatif
        </label>
        <input
          id={searchId}
          type="search"
          value={filters.search}
          onChange={(event) => {
            setSearch(event.target.value);
          }}
          placeholder="Indicatif…"
          autoComplete="off"
          className="h-8 w-full rounded border border-line bg-elevated px-2 text-sm text-ink placeholder:text-ink-faint"
        />
      </div>

      <div className="flex flex-wrap gap-1">
        {VEHICLE_STATUSES.map((status) => (
          <Chip
            key={status}
            dot={STATUS_COLORS[status]}
            active={filters.statuses.includes(status)}
            onClick={() => {
              toggleStatus(status);
            }}
          >
            {STATUS_LABELS[status]}
            <span className="tabular-nums text-ink-faint">{counts[status]}</span>
          </Chip>
        ))}
      </div>

      <div className="flex flex-wrap gap-1">
        {VEHICLE_TYPES.map((type) => (
          <Chip
            key={type}
            active={filters.types.includes(type)}
            onClick={() => {
              toggleType(type);
            }}
          >
            {VEHICLE_TYPE_LABELS[type]}
          </Chip>
        ))}
      </div>

      {isFiltered(filters) ? (
        <Button size="sm" variant="ghost" onClick={clearFilters} className="w-full">
          Tout afficher
        </Button>
      ) : null}
    </div>
  );
}
