'use client';

import { ALERT_STATUSES, ALERT_TYPES, SEVERITIES } from '@sentinel/shared';
import type { AlertStatus } from '@sentinel/shared';

import { isFiltered } from '../../lib/alerts/filters';
import { useAlertUi } from '../../lib/alerts/store';
import { cn } from '../../lib/cn';
import { ALERT_STATUS_LABELS, ALERT_TYPE_LABELS, SEVERITY_LABELS } from '../../lib/labels';
import { Button } from '../ui/button';

/** Pastille de filtre — même geste et même `aria-pressed` qu'au panneau flotte. */
function Chip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'inline-flex items-center rounded border px-2 py-0.5 text-[11px] transition-colors',
        active
          ? 'border-accent bg-accent-soft text-ink'
          : 'border-line text-ink-muted hover:border-line-strong hover:text-ink',
      )}
    >
      {children}
    </button>
  );
}

/** Les états, plus « toutes » : la console sert aussi à relire ce qui a été traité. */
const STATUS_CHOICES: readonly (AlertStatus | 'TOUTES')[] = [...ALERT_STATUSES, 'TOUTES'];

/**
 * Filtres de la console (TASKS.md 7.8).
 *
 * Trois axes, ceux que `GET /alerts` sait appliquer : état, sévérité, type. Le
 * filtrage est fait **par le serveur** — la console n'affiche qu'une page, et
 * filtrer localement une page déjà tronquée donnerait une liste vide en
 * prétendant qu'il n'y a rien.
 */
export function AlertFilters() {
  const filters = useAlertUi((state) => state.filters);
  const setStatus = useAlertUi((state) => state.setStatus);
  const setSeverity = useAlertUi((state) => state.setSeverity);
  const setType = useAlertUi((state) => state.setType);
  const clearFilters = useAlertUi((state) => state.clearFilters);

  return (
    <div className="space-y-2 border-b border-line px-3 py-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-[11px] uppercase tracking-wide text-ink-faint">État</span>
        {STATUS_CHOICES.map((status) => (
          <Chip
            key={status}
            active={filters.status === status}
            onClick={() => {
              setStatus(status);
            }}
          >
            {status === 'TOUTES' ? 'Toutes' : ALERT_STATUS_LABELS[status]}
          </Chip>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-[11px] uppercase tracking-wide text-ink-faint">Sévérité</span>
        {SEVERITIES.map((severity) => (
          <Chip
            key={severity}
            active={filters.severity === severity}
            onClick={() => {
              setSeverity(severity);
            }}
          >
            {SEVERITY_LABELS[severity]}
          </Chip>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-[11px] uppercase tracking-wide text-ink-faint">Type</span>
        {ALERT_TYPES.map((type) => (
          <Chip
            key={type}
            active={filters.type === type}
            onClick={() => {
              setType(type);
            }}
          >
            {ALERT_TYPE_LABELS[type]}
          </Chip>
        ))}

        {isFiltered(filters) ? (
          <Button size="sm" variant="ghost" className="ml-auto" onClick={clearFilters}>
            Revenir aux alertes à traiter
          </Button>
        ) : null}
      </div>
    </div>
  );
}
