'use client';

import { can } from '@sentinel/shared';
import type { MessageView } from '@sentinel/shared';

import { cn } from '../../lib/cn';
import { formatAge } from '../../lib/format';
import { MESSAGE_CODE_LABELS } from '../../lib/labels';
import { useMessageUi } from '../../lib/messages/store';
import { listState } from '../../lib/ui/list-state';
import { ListPlaceholder } from '../ui/list-placeholder';
import type { Thread } from '../../lib/messages/threads';
import { useSession } from '../session-provider';

/** Résumé d'un message en une ligne : le code, et le texte s'il y en a un. */
function summaryOf(message: MessageView): string {
  return message.code === 'LIBRE' && message.body !== null
    ? message.body
    : MESSAGE_CODE_LABELS[message.code];
}

function ThreadRow({
  thread,
  selected,
  now,
  onSelect,
}: {
  thread: Thread;
  selected: boolean;
  now: number;
  onSelect: () => void;
}) {
  const { last } = thread;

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
        <span className="truncate font-mono text-sm text-ink">{thread.callSign}</span>

        {last === null ? null : (
          // Aucune donnée sans son âge (PRD.md §5).
          <span className="shrink-0 text-[11px] tabular-nums text-ink-faint">
            {formatAge(Math.max(0, now - Date.parse(last.deviceTime)))}
          </span>
        )}
      </span>

      <span className="mt-0.5 flex items-baseline justify-between gap-2">
        <span className="truncate text-[11px] text-ink-muted">
          {last === null ? 'aucun message récent' : summaryOf(last)}
        </span>

        {thread.pending > 0 ? (
          /*
           * Ce qui attend une lecture, en chiffre et en couleur d'attention.
           * Pas de rouge : le rouge est réservé à ce qui appelle une réaction
           * immédiate (PRD.md §5), et un message non lu peut être un « rien à
           * signaler ». Son code, lui, porte l'urgence dans le fil.
           */
          <span className="shrink-0 rounded-full bg-warn/20 px-1.5 text-[10px] font-medium tabular-nums text-warn">
            {thread.pending}
          </span>
        ) : null}
      </span>
    </button>
  );
}

/**
 * Colonne des fils (TASKS.md 7.9).
 *
 * Elle liste **tous les véhicules visibles**, pas seulement ceux qui ont écrit :
 * on ouvre un fil pour envoyer un ordre, pas seulement pour répondre. Les
 * véhicules muets se rangent après les autres (`sortThreads`), ce qui garde la
 * colonne utile sans les faire disparaître.
 *
 * Les **diffusions** ont leur entrée propre, en tête : elles n'appartiennent à
 * aucun véhicule, et leur historique est ce qui permet de vérifier ce qui a été
 * transmis à toute une unité.
 */
export function ThreadList({
  threads,
  broadcasts,
  now,
  pending,
  failed,
  onRetry,
}: {
  threads: readonly Thread[];
  broadcasts: readonly MessageView[];
  now: number;
  /** L'instantané de flotte ou le relevé de messages est encore attendu. */
  pending: boolean;
  failed: boolean;
  onRetry: () => void;
}) {
  const user = useSession((state) => state.user);
  const selection = useMessageUi((state) => state.selection);
  const search = useMessageUi((state) => state.search);
  const setSearch = useMessageUi((state) => state.setSearch);
  const selectVehicle = useMessageUi((state) => state.selectVehicle);
  const selectBroadcasts = useMessageUi((state) => state.selectBroadcasts);

  const mayBroadcast = user !== null && can(user, 'broadcast', 'message');
  const lastBroadcast = broadcasts[0] ?? null;

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <div className="border-b border-line p-1.5">
        <input
          type="search"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
          }}
          placeholder="Indicatif…"
          aria-label="Rechercher un véhicule"
          className="h-7 w-full rounded border border-line bg-elevated px-2 text-xs text-ink placeholder:text-ink-faint"
        />
      </div>

      {/* L'historique des diffusions reste consultable par tous ceux qui lisent
          la messagerie ; seul l'envoi demande le droit de diffuser. */}
      {mayBroadcast || broadcasts.length > 0 ? (
        <div className="border-b border-line p-1.5">
          <button
            type="button"
            onClick={selectBroadcasts}
            aria-pressed={selection?.kind === 'diffusion'}
            className={cn(
              'w-full rounded px-2 py-1.5 text-left transition-colors',
              selection?.kind === 'diffusion'
                ? 'bg-accent-soft ring-1 ring-accent'
                : 'hover:bg-elevated',
            )}
          >
            <span className="flex items-baseline justify-between gap-2">
              <span className="text-sm text-ink">Diffusions</span>
              {lastBroadcast === null ? null : (
                <span className="shrink-0 text-[11px] tabular-nums text-ink-faint">
                  {formatAge(Math.max(0, now - Date.parse(lastBroadcast.deviceTime)))}
                </span>
              )}
            </span>
            <span className="mt-0.5 block truncate text-[11px] text-ink-muted">
              {lastBroadcast === null ? 'aucune diffusion récente' : summaryOf(lastBroadcast)}
            </span>
          </button>
        </div>
      ) : null}

      {/* Comme en flotte : on ne dit « aucun véhicule » qu'une fois la réponse
          arrivée (TASKS.md 7.14). */}
      <ListPlaceholder
        state={listState({ pending, failed, count: threads.length })}
        loading="Chargement des fils…"
        failure="La messagerie n’a pas pu être chargée."
        empty={
          search.trim() === ''
            ? 'Aucun véhicule dans votre périmètre.'
            : 'Aucun indicatif ne correspond.'
        }
        onRetry={onRetry}
      />

      {threads.length === 0 ? null : (
        <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-1.5">
          {threads.map((thread) => (
            <li key={thread.vehicleId}>
              <ThreadRow
                thread={thread}
                now={now}
                selected={
                  selection?.kind === 'vehicule' && selection.vehicleId === thread.vehicleId
                }
                onSelect={() => {
                  selectVehicle(thread.vehicleId);
                }}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
