'use client';

import { can } from '@sentinel/shared';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';

import { Composer } from '../../../components/messages/composer';
import { MessageList } from '../../../components/messages/message-list';
import { ThreadList } from '../../../components/messages/thread-list';
import { useApiClient, useSession } from '../../../components/session-provider';
import { Card } from '../../../components/ui/card';
import { ListPlaceholder } from '../../../components/ui/list-placeholder';
import { StatusBadge } from '../../../components/ui/status-badge';
import { fetchFleetSnapshot, fleetKeys } from '../../../lib/api/fleet';
import {
  MESSAGES_REFRESH_MS,
  THREAD_LIMIT,
  fetchRecentMessages,
  fetchVehicleMessages,
  messageKeys,
} from '../../../lib/api/messages';
import { useElapsed } from '../../../lib/hooks/use-elapsed';
import { useNow } from '../../../lib/hooks/use-now';
import { statusAt } from '../../../lib/map/status';
import { useMessageUi } from '../../../lib/messages/store';
import { listState } from '../../../lib/ui/list-state';
import {
  broadcastsOf,
  buildThreads,
  chronological,
  filterThreads,
  sortThreads,
} from '../../../lib/messages/threads';

/**
 * Messagerie tactique (TASKS.md 7.9, PRD.md §2 F4).
 *
 * Deux colonnes : les fils à gauche, la conversation à droite. La colonne des
 * fils est **croisée** entre le répertoire de la flotte et le dernier relevé de
 * messages : l'API ne rend pas d'agrégat par véhicule, et un fil doit exister
 * même pour un véhicule qui n'a jamais écrit — c'est là qu'on lui envoie un
 * ordre.
 *
 * **L'écran se relève toutes les vingt secondes**, et c'est une rustine
 * assumée : le contrat temps réel ne porte aucun événement de messagerie (note
 * de la phase 4 — `message:*` n'est pas déclaré parce que rien ne l'émet). Le
 * sondage est borné à cet écran et à sa durée d'affichage ; il disparaîtra avec
 * l'événement qui le rendra inutile. Sans lui, un message reçu d'un équipage
 * n'apparaîtrait qu'au changement de fil, ce qui d'une messagerie tactique
 * ferait une boîte aux lettres.
 */
export default function MessagesPage() {
  const client = useApiClient();
  const user = useSession((state) => state.user);
  const now = useNow();

  const selection = useMessageUi((state) => state.selection);
  const search = useMessageUi((state) => state.search);

  const snapshot = useQuery({
    queryKey: fleetKeys.snapshot(),
    queryFn: ({ signal }) => fetchFleetSnapshot(client, signal),
  });

  const recent = useQuery({
    queryKey: messageKeys.recent(),
    queryFn: ({ signal }) => fetchRecentMessages(client, signal),
    refetchInterval: MESSAGES_REFRESH_MS,
  });

  const vehicleId = selection?.kind === 'vehicule' ? selection.vehicleId : null;

  const thread = useQuery({
    queryKey: messageKeys.forVehicle(vehicleId ?? '', THREAD_LIMIT),
    queryFn: ({ signal }) => fetchVehicleMessages(client, vehicleId ?? '', THREAD_LIMIT, signal),
    enabled: vehicleId !== null,
    refetchInterval: MESSAGES_REFRESH_MS,
  });

  // L'instantané vieillit comme ailleurs, sur l'horloge du poste seule : c'est
  // ce qui permet d'afficher un statut de liaison juste sans supposer les deux
  // horloges alignées (voir `lib/map/status.ts`).
  const elapsed = useElapsed(snapshot.dataUpdatedAt);

  const messages = useMemo(() => recent.data?.messages ?? [], [recent.data]);
  const vehicles = useMemo(() => snapshot.data?.vehicles ?? [], [snapshot.data]);

  const threads = useMemo(
    () => sortThreads(filterThreads(buildThreads(vehicles, messages), search)),
    [vehicles, messages, search],
  );

  const broadcasts = useMemo(() => broadcastsOf(messages), [messages]);

  const vehicle = useMemo(
    () => vehicles.find((candidate) => candidate.vehicleId === vehicleId) ?? null,
    [vehicles, vehicleId],
  );

  const shown = useMemo(
    () =>
      selection?.kind === 'diffusion'
        ? chronological(broadcasts)
        : chronological(thread.data?.messages ?? []),
    [selection, broadcasts, thread.data],
  );

  const mayCreate = user !== null && can(user, 'create', 'message');
  const mayBroadcast = user !== null && can(user, 'broadcast', 'message');

  return (
    <Card className="h-full flex-row">
      <aside className="flex w-72 min-h-0 shrink-0 flex-col border-r border-line">
        <ThreadList
          threads={threads}
          broadcasts={broadcasts}
          now={now}
          pending={snapshot.isPending || recent.isPending}
          failed={snapshot.isError || recent.isError}
          onRetry={() => {
            void snapshot.refetch();
            void recent.refetch();
          }}
        />
      </aside>

      <section className="flex min-h-0 min-w-0 flex-1 flex-col">
        {selection === null ? (
          <div className="flex flex-1 items-center justify-center p-6">
            <p className="max-w-sm text-center text-xs text-ink-muted">
              Choisissez un véhicule pour ouvrir son fil{mayBroadcast ? ', ou les diffusions' : ''}.
            </p>
          </div>
        ) : null}

        {selection?.kind === 'vehicule' ? (
          <>
            <header className="flex shrink-0 items-baseline gap-3 border-b border-line px-3 py-2">
              <h1 className="font-mono text-sm text-ink">{vehicle?.callSign ?? 'Véhicule'}</h1>
              {vehicle === null ? null : (
                <StatusBadge status={statusAt(vehicle, elapsed)} className="text-ink-muted" />
              )}
              <span className="ml-auto text-[11px] text-ink-faint">
                {thread.isFetching
                  ? 'relève…'
                  : `relevé toutes les ${MESSAGES_REFRESH_MS / 1_000} s`}
              </span>
            </header>

            {/* Le fil a ses trois états comme les listes : sans cela, un
                échec de chargement affichait « aucun message dans ce fil » —
                le plus trompeur des messages sur une messagerie. */}
            <ListPlaceholder
              state={listState({
                pending: thread.isPending,
                failed: thread.isError,
                count: shown.length,
              })}
              loading="Chargement du fil…"
              failure="Ce fil n’a pas pu être chargé."
              empty="Aucun message dans ce fil."
              onRetry={() => {
                void thread.refetch();
              }}
            />

            {shown.length === 0 ? null : <MessageList messages={shown} now={now} acknowledgeable />}

            {mayCreate && vehicleId !== null ? (
              <Composer
                target={{ kind: 'vehicle', vehicleId }}
                confirmation={false}
                /* Ce que l'envoi fait réellement : le serveur enregistre, la
                   remise dépend de la liaison du terminal. Promettre une
                   remise immédiate serait faux dès la première perte de
                   liaison — et c'est précisément là qu'on écrit. */
                hint="Le message est enregistré au poste ; sa remise suit la liaison du terminal."
              />
            ) : null}
          </>
        ) : null}

        {selection?.kind === 'diffusion' ? (
          <>
            <header className="flex shrink-0 items-baseline gap-3 border-b border-line px-3 py-2">
              <h1 className="text-sm text-ink">Diffusions</h1>
              <span className="text-[11px] text-ink-faint">
                messages adressés à une unité entière
              </span>
            </header>

            <ListPlaceholder
              state={listState({
                pending: recent.isPending,
                failed: recent.isError,
                count: shown.length,
              })}
              loading="Chargement des diffusions…"
              failure="Les diffusions n’ont pas pu être chargées."
              empty="Aucune diffusion récente."
              onRetry={() => {
                void recent.refetch();
              }}
            />

            {shown.length === 0 ? null : (
              <MessageList messages={shown} now={now} acknowledgeable={false} />
            )}

            {mayBroadcast ? (
              <Composer
                target={{ kind: 'all' }}
                confirmation
                hint="Diffusion générale : votre unité et toutes ses sous-unités."
              />
            ) : (
              <p className="shrink-0 border-t border-line p-2.5 text-[11px] text-ink-faint">
                {/* Le droit de diffuser est distinct de celui d'écrire à un
                    véhicule : une diffusion atteint des équipages qui ne
                    peuvent pas la refuser (PRD.md §1). */}
                Votre rôle ne permet pas la diffusion.
              </p>
            )}
          </>
        ) : null}
      </section>
    </Card>
  );
}
