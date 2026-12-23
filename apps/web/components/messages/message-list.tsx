'use client';

import { MESSAGE_PRIORITY, can } from '@sentinel/shared';
import type { MessageStatus, MessageView } from '@sentinel/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';

import { advanceMessageStatus, messageKeys } from '../../lib/api/messages';
import { cn } from '../../lib/cn';
import { formatAge, formatLatLon } from '../../lib/format';
import {
  MESSAGE_CODE_LABELS,
  MESSAGE_DIRECTION_LABELS,
  MESSAGE_STATUS_LABELS,
} from '../../lib/labels';
import { acknowledgeFailure } from '../../lib/messages/errors';
import { awaitsReading } from '../../lib/messages/threads';
import { useApiClient, useSession } from '../session-provider';
import { Alert } from '../ui/alert';
import { Button } from '../ui/button';
import { SeverityBadge } from '../ui/severity-badge';

/**
 * Un message du fil.
 *
 * Reçu à gauche, envoyé à droite : c'est la convention de toutes les
 * messageries, et elle épargne de lire un libellé pour savoir qui parle. Le
 * libellé est là quand même — la position n'est pas seule à porter le sens
 * (PRD.md §5), et un fil imprimé ou lu par un lecteur d'écran perd la mise en
 * page.
 *
 * **La priorité vient du code**, jamais de l'expéditeur (PRD.md §2 F4) : une
 * demande de renfort est urgente que l'équipage la coche ou non. L'étiquette
 * n'apparaît qu'au-dessus de `NORMALE` — quatre lignes sur cinq étiquetées
 * « normale » ne signaleraient plus rien.
 */
function Bubble({
  message,
  now,
  onAdvance,
  pending,
}: {
  message: MessageView;
  now: number;
  onAdvance: ((status: MessageStatus) => void) | null;
  pending: boolean;
}) {
  const received = message.direction === 'VEHICULE_VERS_PC';
  const priority = MESSAGE_PRIORITY[message.code];
  const age = formatAge(Math.max(0, now - Date.parse(message.deviceTime)));

  return (
    <li className={cn('flex', received ? 'justify-start' : 'justify-end')}>
      <div
        className={cn(
          'max-w-lg rounded border px-2.5 py-1.5',
          received ? 'border-line bg-elevated' : 'border-accent/40 bg-accent-soft',
          // L'urgence se voit avant d'être lue, sans que le rouge devienne
          // décoratif : c'est un message qui appelle une réaction.
          priority === 'URGENTE' && received && 'border-alert/60',
        )}
      >
        <div className="flex items-baseline gap-2">
          {priority === 'NORMALE' || priority === 'BASSE' ? null : (
            <SeverityBadge severity={priority} />
          )}
          <span className="text-xs text-ink">{MESSAGE_CODE_LABELS[message.code]}</span>
          <span className="ml-auto shrink-0 text-[11px] tabular-nums text-ink-faint">{age}</span>
        </div>

        {message.body === null ? null : (
          <p className="mt-1 whitespace-pre-wrap break-words text-xs leading-snug text-ink-muted">
            {message.body}
          </p>
        )}

        {message.position === null ? null : (
          // « Un message porte toujours la position au moment de l'envoi »
          // (PRD.md §2 F4) : sans elle, une demande de renfort n'indique pas où
          // envoyer le renfort.
          <p className="mt-1 font-mono text-[11px] text-ink-faint">
            {formatLatLon(message.position.lat, message.position.lon)}
          </p>
        )}

        <p className="mt-1 text-[11px] text-ink-faint">
          {MESSAGE_DIRECTION_LABELS[message.direction]} · {MESSAGE_STATUS_LABELS[message.status]}
          {message.readAt === null
            ? null
            : ` · lu il y a ${formatAge(Math.max(0, now - Date.parse(message.readAt)))}`}
          {message.handledAt === null
            ? null
            : ` · traité il y a ${formatAge(Math.max(0, now - Date.parse(message.handledAt)))}`}
        </p>

        {onAdvance === null ? null : (
          <div className="mt-1.5 flex gap-1.5">
            {awaitsReading(message) ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={pending}
                onClick={() => {
                  onAdvance('LU');
                }}
              >
                Marquer lu
              </Button>
            ) : null}

            {message.status === 'TRAITE' ? null : (
              <Button
                size="sm"
                variant="ghost"
                disabled={pending}
                onClick={() => {
                  onAdvance('TRAITE');
                }}
              >
                Marquer traité
              </Button>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

/**
 * Le fil, du plus ancien au plus récent (TASKS.md 7.9).
 *
 * Les **accusés** ne sont proposés que sur les messages reçus : `ENVOYE` →
 * `RECU` → `LU` → `TRAITE` décrit un aller-retour, et les deux premiers états
 * appartiennent au terminal. Poser un accusé de lecture sur un message que le
 * poste vient d'envoyer reviendrait à accuser réception de soi-même — le
 * serveur l'accepterait (il ne connaît que la permission), l'interface ne le
 * propose pas.
 *
 * La liste défile jusqu'en bas à l'arrivée d'un message : le dernier mot d'une
 * conversation est celui qu'on vient lire.
 */
export function MessageList({
  messages,
  now,
  acknowledgeable,
}: {
  messages: readonly MessageView[];
  now: number;
  /** Faux pour les diffusions : un message envoyé n'attend pas d'accusé du poste. */
  acknowledgeable: boolean;
}) {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const user = useSession((state) => state.user);

  const bottom = useRef<HTMLDivElement>(null);
  const count = messages.length;

  const advance = useMutation({
    mutationFn: ({ id, status }: { id: string; status: MessageStatus }) =>
      advanceMessageStatus(client, id, status),
    onSuccess() {
      // Le fil et la colonne changent ensemble : le compteur de messages en
      // attente de la colonne se lit dans le même relevé.
      void queryClient.invalidateQueries({ queryKey: messageKeys.all });
    },
  });

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [count]);

  const mayUpdate = user !== null && can(user, 'update', 'message');

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-3">
      {/* Ni attente, ni échec, ni vide : c'est l'écran qui les porte, une fois
          pour ses deux fils (TASKS.md 7.14). Ce composant ne fait que rendre
          les messages qu'on lui donne. */}
      {messages.length === 0 ? null : (
        <ul className="space-y-2">
          {messages.map((message) => (
            <Bubble
              key={message.id}
              message={message}
              now={now}
              pending={advance.isPending}
              onAdvance={
                mayUpdate && acknowledgeable && message.direction === 'VEHICULE_VERS_PC'
                  ? (status) => {
                      advance.mutate({ id: message.id, status });
                    }
                  : null
              }
            />
          ))}
        </ul>
      )}

      {advance.isError ? (
        <Alert tone="error" className="mt-2">
          {acknowledgeFailure(advance.error)}
        </Alert>
      ) : null}

      <div ref={bottom} />
    </div>
  );
}
