'use client';

import { MESSAGE_PRIORITY } from '@sentinel/shared';
import type { MessageView } from '@sentinel/shared';
import { useQuery } from '@tanstack/react-query';

import { SHEET_MESSAGE_LIMIT, fetchVehicleMessages, messageKeys } from '../../lib/api/messages';
import { formatAge } from '../../lib/format';
import { listState } from '../../lib/ui/list-state';
import {
  MESSAGE_CODE_LABELS,
  MESSAGE_DIRECTION_LABELS,
  MESSAGE_STATUS_LABELS,
} from '../../lib/labels';
import { useApiClient } from '../session-provider';
import { ListPlaceholder } from '../ui/list-placeholder';

/**
 * Âge d'un message, mesuré sur l'horloge du poste.
 *
 * `deviceTime` vient du terminal ; le comparer à `Date.now()` suppose les deux
 * horloges alignées. Pour un message, l'approximation est acceptable là où
 * elle ne l'était pas pour un statut de véhicule : rien ne bascule de couleur
 * sur ce calcul, et l'API ne rend pas d'âge précalculé pour la messagerie
 * comme elle le fait pour les positions. La nuance est notée pour qu'on ne
 * croie pas à un oubli.
 */
function ageOf(message: MessageView, now: number): number {
  return Math.max(0, now - Date.parse(message.deviceTime));
}

function MessageLine({ message, now }: { message: MessageView; now: number }) {
  const urgent = MESSAGE_PRIORITY[message.code] === 'URGENTE';

  return (
    <li className="border-t border-line py-1.5 first:border-t-0">
      <div className="flex items-baseline justify-between gap-2">
        <span className="flex items-center gap-1.5 text-xs text-ink">
          {urgent ? (
            // Le rouge reste réservé à ce qui appelle une réaction (PRD.md §5) ;
            // un message urgent en fait partie — PRD.md §2 F4 lui associe une
            // alerte sonore et visuelle. Le mot accompagne la couleur.
            <span className="rounded-sm bg-alert/15 px-1 text-[10px] font-medium text-alert">
              Urgent
            </span>
          ) : null}
          {MESSAGE_CODE_LABELS[message.code]}
        </span>
        <span className="shrink-0 text-[11px] tabular-nums text-ink-faint">
          {formatAge(ageOf(message, now))}
        </span>
      </div>

      {message.body === null ? null : (
        <p className="mt-0.5 text-[11px] leading-snug text-ink-muted">{message.body}</p>
      )}

      <p className="mt-0.5 text-[11px] text-ink-faint">
        {MESSAGE_DIRECTION_LABELS[message.direction]} · {MESSAGE_STATUS_LABELS[message.status]}
      </p>
    </li>
  );
}

/**
 * Derniers messages d'un véhicule (TASKS.md 7.5).
 *
 * Sa propre requête, sa propre clé de cache : la fiche s'ouvre et se ferme au
 * gré des sélections, et rattacher ces messages à l'instantané de flotte
 * aurait rechargé la messagerie de tous les véhicules à chaque rafraîchissement
 * de la carte.
 *
 * Le composant n'est monté que si l'appelant a vérifié la permission `read
 * message` : l'`ANALYSTE` n'a pas la messagerie (PRD.md §1), et lui présenter
 * une section vide laisserait croire qu'il n'y a pas de message plutôt qu'il
 * n'y a pas d'accès.
 */
export function VehicleMessages({ vehicleId }: { vehicleId: string }) {
  const client = useApiClient();

  const messages = useQuery({
    queryKey: messageKeys.forVehicle(vehicleId, SHEET_MESSAGE_LIMIT),
    queryFn: ({ signal }) => fetchVehicleMessages(client, vehicleId, SHEET_MESSAGE_LIMIT, signal),
  });

  const now = Date.now();

  return (
    <section className="border-t border-line p-2.5">
      <h3 className="mb-1 text-[11px] font-medium uppercase tracking-wide text-ink-faint">
        Derniers messages
      </h3>

      <ListPlaceholder
        state={listState({
          pending: messages.isPending,
          failed: messages.isError,
          count: messages.data?.messages.length ?? 0,
        })}
        loading="Chargement des messages…"
        failure="La messagerie est indisponible."
        empty="Aucun message."
        onRetry={() => {
          void messages.refetch();
        }}
      />

      {messages.isSuccess && messages.data.messages.length > 0 ? (
        <>
          <ul>
            {messages.data.messages.map((message) => (
              <MessageLine key={message.id} message={message} now={now} />
            ))}
          </ul>

          {/* La fiche n'est pas le fil : dire qu'elle est tronquée évite de
              prendre cinq lignes pour la conversation entière. */}
          {messages.data.nextCursor === null ? null : (
            <p className="mt-1.5 text-[11px] text-ink-faint">
              {SHEET_MESSAGE_LIMIT} derniers messages ; le fil complet est dans la messagerie.
            </p>
          )}
        </>
      ) : null}
    </section>
  );
}
