import type { VehicleStatus } from '@sentinel/shared';

import { cn } from '../../lib/cn';
import { STATUS_COLORS, STATUS_LABELS } from '../../lib/map/status';

/**
 * Pastille de statut : couleur **et** libellé.
 *
 * Jamais la pastille seule. PRD.md §5 : « la couleur n'est jamais le seul
 * porteur d'information ». Les couleurs sont celles de la carte, importées de
 * `lib/map/status` — une liste qui afficherait un vert légèrement différent de
 * celui des marqueurs laisserait croire à deux états distincts.
 */
export function StatusBadge({
  status,
  className,
  compact = false,
}: {
  status: VehicleStatus;
  className?: string;
  /** N'affiche que la pastille, le libellé restant lisible aux lecteurs d'écran. */
  compact?: boolean;
}) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 text-xs', className)}>
      <span
        aria-hidden="true"
        className="size-2 shrink-0 rounded-full"
        style={{ backgroundColor: STATUS_COLORS[status] }}
      />
      <span className={cn(compact && 'sr-only')}>{STATUS_LABELS[status]}</span>
    </span>
  );
}
