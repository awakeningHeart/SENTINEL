'use client';

import { AUDIT_ACTIONS } from '@sentinel/shared';
import type { AdminUserView, AuditAction, AuditEntry } from '@sentinel/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { auditLabel, summarizeMetadata } from '../../lib/admin/audit';
import { NO_AUDIT_FILTERS, adminKeys, fetchAudit } from '../../lib/api/admin';
import type { AuditFilters } from '../../lib/api/admin';
import { formatClock, formatDay } from '../../lib/format';
import { AUDIT_ACTION_LABELS } from '../../lib/labels';
import { listState } from '../../lib/ui/list-state';
import { ListPlaceholder } from '../ui/list-placeholder';
import { useApiClient } from '../session-provider';
import { Button } from '../ui/button';

const FIELD = 'h-8 rounded border border-line bg-elevated px-2 text-xs text-ink';

/**
 * Journal d'audit (PRD.md §2 F7, SECURITY.md §6).
 *
 * En lecture seule, et il ne peut pas en être autrement : la table est
 * **append-only**, le droit de modification lui est retiré au niveau SQL. Aucun
 * bouton n'y est donc proposé — pas même « effacer les anciennes lignes », qui
 * est exactement ce qu'un journal d'audit doit rendre impossible.
 *
 * La pagination descend par **curseur** et non par décalage : le journal
 * grossit pendant qu'on le lit, et un `OFFSET` ferait sauter ou répéter des
 * lignes.
 */
export function AuditTable({ users }: { users: readonly AdminUserView[] }) {
  const client = useApiClient();

  const [filters, setFilters] = useState<AuditFilters>(NO_AUDIT_FILTERS);
  /** Pages déjà chargées, dans l'ordre : le « charger plus » les empile. */
  const [pages, setPages] = useState<readonly (readonly AuditEntry[])[]>([]);
  const [before, setBefore] = useState<string | null>(null);

  const audit = useQuery({
    queryKey: [...adminKeys.audit(filters), before],
    queryFn: ({ signal }) => fetchAudit(client, filters, before, signal),
  });

  const entries = [...pages.flat(), ...(audit.data?.entries ?? [])];
  const authorOf = (actorId: string | null): string =>
    actorId === null
      ? 'système'
      : (users.find((user) => user.id === actorId)?.username ?? 'compte supprimé');

  const changeFilters = (next: AuditFilters): void => {
    // Changer de filtre repart de la première page : empiler des pages issues
    // de deux filtres différents produirait une liste que personne ne pourrait
    // interpréter.
    setFilters(next);
    setPages([]);
    setBefore(null);
  };

  return (
    <div className="space-y-3 p-3">
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-ink-faint">Action</span>
          <select
            value={filters.action ?? ''}
            onChange={(event) => {
              changeFilters({
                ...filters,
                action: event.target.value === '' ? null : (event.target.value as AuditAction),
              });
            }}
            className={FIELD}
          >
            <option value="">Toutes</option>
            {AUDIT_ACTIONS.map((action) => (
              <option key={action} value={action}>
                {AUDIT_ACTION_LABELS[action]}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-ink-faint">Auteur</span>
          <select
            value={filters.actorId ?? ''}
            onChange={(event) => {
              changeFilters({
                ...filters,
                actorId: event.target.value === '' ? null : event.target.value,
              });
            }}
            className={FIELD}
          >
            <option value="">Tous</option>
            {users.map((user) => (
              <option key={user.id} value={user.id}>
                {user.username}
              </option>
            ))}
          </select>
        </label>

        <p className="ml-auto max-w-md text-[11px] leading-snug text-ink-faint">
          {/* Le dire ici évite qu'on cherche un bouton qui n'existera jamais. */}
          Journal en ajout seul : aucune ligne ne peut être modifiée ni supprimée, y compris par un
          administrateur. Votre propre consultation y figure.
        </p>
      </div>

      <ListPlaceholder
        state={listState({
          // Les pages déjà empilées comptent : demander la suivante ne doit pas
          // faire disparaître ce qu'on est en train de lire.
          pending: audit.isPending && entries.length === 0,
          failed: audit.isError,
          count: entries.length,
        })}
        loading="Chargement du journal…"
        failure="Le journal n’a pas pu être chargé."
        empty="Aucune ligne ne correspond à ces filtres."
        onRetry={() => {
          void audit.refetch();
        }}
      />

      {entries.length === 0 ? null : (
        <table className="w-full text-left text-xs">
          <thead className="text-[11px] uppercase tracking-wide text-ink-faint">
            <tr>
              <th scope="col" className="py-1 font-medium">
                Quand
              </th>
              <th scope="col" className="py-1 font-medium">
                Auteur
              </th>
              <th scope="col" className="py-1 font-medium">
                Action
              </th>
              <th scope="col" className="py-1 font-medium">
                Cible
              </th>
              <th scope="col" className="py-1 font-medium">
                Détail
              </th>
            </tr>
          </thead>

          <tbody>
            {entries.map((entry) => (
              <tr key={entry.id} className="border-t border-line align-top">
                <td className="whitespace-nowrap py-1.5 tabular-nums text-ink-muted">
                  {formatDay(Date.parse(entry.createdAt))}{' '}
                  {formatClock(Date.parse(entry.createdAt))}
                </td>
                <td className="py-1.5 font-mono text-ink-muted">{authorOf(entry.actorId)}</td>
                <td className="py-1.5 text-ink">{auditLabel(entry.action)}</td>
                <td className="py-1.5 text-[11px] text-ink-faint">
                  {entry.targetType ?? ''}
                  {entry.targetId === null ? '' : ` ${entry.targetId.slice(0, 8)}…`}
                </td>
                <td className="py-1.5 text-[11px] text-ink-faint">
                  {summarizeMetadata(entry.metadata)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {audit.data?.nextCursor === null || audit.data === undefined ? null : (
        <Button
          size="sm"
          variant="secondary"
          disabled={audit.isFetching}
          onClick={() => {
            // La page courante est empilée avant qu'on demande la suivante :
            // c'est ce qui rend le défilement cumulatif sans conserver deux
            // copies de la même liste.
            setPages((held) => [...held, audit.data.entries]);
            setBefore(audit.data.nextCursor);
          }}
        >
          {audit.isFetching ? 'Chargement…' : 'Lignes plus anciennes'}
        </Button>
      )}
    </div>
  );
}
