'use client';

import { can } from '@sentinel/shared';
import type { FleetVehicle, MessageCode, MessageView } from '@sentinel/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';

import {
  MESSAGES_REFRESH_MS,
  THREAD_LIMIT,
  fetchVehicleMessages,
  messageKeys,
  sendMessage,
} from '../../lib/api/messages';
import { cn } from '../../lib/cn';
import { formatHourMinute } from '../../lib/format';
import { MESSAGE_CODE_LABELS, MESSAGE_STATUS_LABELS } from '../../lib/labels';
import { toInput } from '../../lib/messages/compose';
import { sendFailure } from '../../lib/messages/errors';
import { chronological } from '../../lib/messages/threads';
import { listState } from '../../lib/ui/list-state';
import { useApiClient, useSession } from '../session-provider';
import { Alert } from '../ui/alert';
import { Card, CardHeader } from '../ui/card';
import { Icon } from '../ui/icon';
import { ListPlaceholder } from '../ui/list-placeholder';

/**
 * Codes proposés au poste, dans l'ordre du design.
 *
 * `MISSION_RECUE` et `OBSERVATION` n'y sont pas : ce sont des réponses
 * d'équipage, et un poste qui s'accuserait réception à lui-même n'aurait aucun
 * sens. `LIBRE` non plus — c'est le champ de saisie, juste en dessous.
 */
const QUICK_CODES: readonly MessageCode[] = ['RAS', 'RENFORT', 'PANNE', 'CARBURANT', 'MEDICAL'];

/** Ce que dit l'accusé, selon l'état rendu par le serveur. */
const ACK_TEXT: Record<string, string> = {
  ENVOYE: '✓ envoyé',
  RECU: '✓ reçu',
  LU: '✓✓ lu',
  TRAITE: '✓✓ traité',
};

function Bubble({ message }: { message: MessageView }) {
  const incoming = message.direction === 'VEHICULE_VERS_PC';
  const urgent = message.code === 'MEDICAL' || message.code === 'RENFORT';

  return (
    <li
      className={cn(
        'max-w-[92%] rounded-md border px-2.5 py-1.5 text-[13.5px] leading-[1.3]',
        incoming ? 'self-start border-l-[3px] border-l-khaki' : 'self-end border-r-[3px]',
        incoming
          ? 'border-line bg-elevated'
          : 'border-accent-soft border-r-accent bg-accent-soft/25',
        urgent && incoming && 'border-alert border-l-alert bg-alert-soft',
      )}
    >
      <div className="mb-px flex items-baseline gap-[7px] font-mono text-[10.5px] text-ink-muted">
        <span className={cn('font-semibold', incoming ? 'text-khaki' : 'text-accent-hi')}>
          {incoming ? 'ÉQUIPAGE' : 'PC'}
        </span>
        {urgent && incoming ? (
          <span className="rounded-[2px] bg-alert px-1.5 font-semibold tracking-[1px] text-white">
            URGENT
          </span>
        ) : null}
        <time>{formatHourMinute(Date.parse(message.deviceTime))}</time>
        {incoming ? null : (
          <span
            className={cn(
              'ml-auto',
              message.status === 'LU' || message.status === 'TRAITE'
                ? 'text-accent-hi'
                : message.status === 'RECU'
                  ? 'text-ink-muted'
                  : 'text-ink-faint',
            )}
          >
            {/* L'accusé vient du serveur, jamais d'un compte à rebours local :
                la maquette simulait « reçu » après 1,8 s, ce qui aurait fait
                dire à l'écran que le boîtier a répondu alors que rien n'est
                parti. */}
            {ACK_TEXT[message.status] ?? MESSAGE_STATUS_LABELS[message.status]}
          </span>
        )}
      </div>

      {MESSAGE_CODE_LABELS[message.code]}
      {message.body === null ? null : (
        <span className="block whitespace-pre-wrap break-words">{message.body}</span>
      )}
    </li>
  );
}

/**
 * Messagerie tactique (design SITAC v2, § 8).
 *
 * Un destinataire, un fil, cinq codes et un champ libre. Le code **est** le
 * message : PRD.md §2 F4 impose des messages courts et codés, parce que le lien
 * radio coûte cher et qu'un opérateur qui tape une phrase sous pression écrit
 * autre chose que ce qu'il pense. Le champ libre reste là pour le reste, et
 * c'est le seul cas où un texte accompagne un code.
 */
export function TacticalMessaging({
  vehicles,
  selectedId,
  onSelect,
  focusNonce,
}: {
  vehicles: readonly FleetVehicle[];
  selectedId: string | null;
  onSelect: (vehicleId: string) => void;
  /**
   * Change à chaque « CONTACTER » de la fiche véhicule.
   *
   * Un compteur plutôt qu'un booléen : contacter deux fois le même véhicule doit
   * remettre le curseur dans la saisie les deux fois, ce qu'un booléen déjà
   * vrai ne déclencherait pas.
   */
  focusNonce: number;
}) {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const user = useSession((state) => state.user);

  const [body, setBody] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const bottom = useRef<HTMLDivElement>(null);

  const mayWrite = user !== null && can(user, 'create', 'message');
  const recipient = selectedId ?? vehicles[0]?.vehicleId ?? null;

  const thread = useQuery({
    queryKey: messageKeys.forVehicle(recipient ?? '', THREAD_LIMIT),
    queryFn: ({ signal }) => fetchVehicleMessages(client, recipient ?? '', THREAD_LIMIT, signal),
    enabled: recipient !== null,
    refetchInterval: MESSAGES_REFRESH_MS,
  });

  const send = useMutation({
    mutationFn: (code: MessageCode) => {
      if (recipient === null) throw new Error('aucun destinataire');

      const draft = toInput({ code, body }, { kind: 'vehicle', vehicleId: recipient });
      if (draft === null) throw new Error('message incomplet');

      return sendMessage(client, draft);
    },
    onSuccess() {
      setBody('');
      void queryClient.invalidateQueries({ queryKey: messageKeys.all });
    },
  });

  const messages = chronological(thread.data?.messages ?? []);
  const count = messages.length;

  useEffect(() => {
    // Le dernier mot d'une conversation est celui qu'on vient lire.
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [count]);

  useEffect(() => {
    if (focusNonce > 0) input.current?.focus();
  }, [focusNonce]);

  return (
    <Card className="flex-[1.15]">
      <CardHeader
        title="MESSAGERIE TACTIQUE"
        icon={<Icon name="messages" size={16} className="text-khaki" strokeWidth={1.8} />}
      />

      <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-[7px] text-[12px] tracking-[1px] text-ink-muted">
        <label htmlFor="destinataire">DESTINATAIRE</label>
        <select
          id="destinataire"
          value={recipient ?? ''}
          onChange={(event) => {
            onSelect(event.target.value);
          }}
          className="rounded-[4px] border border-line bg-input px-1.5 py-0.5 font-mono text-[12px] text-ink outline-none"
        >
          {vehicles.map((vehicle) => (
            <option key={vehicle.vehicleId} value={vehicle.vehicleId}>
              {vehicle.callSign}
            </option>
          ))}
        </select>
        {/* Ce que le lien est vraiment : du HTTP sur TLS, pas une radio
            chiffrée. La maquette annonçait « CANAL CHIFFRÉ · V/UHF » ; le
 protocole radio n'existe pas encore. */}
        <span className="ml-auto text-[10.5px] text-ink-faint">MESSAGES CODÉS · TLS</span>
      </div>

      <div className="flex min-h-[60px] flex-1 flex-col overflow-y-auto px-3 py-2">
        <ListPlaceholder
          state={listState({
            pending: recipient !== null && thread.isPending,
            failed: thread.isError,
            count,
          })}
          loading="Chargement du fil…"
          failure="Le fil n’a pas pu être chargé."
          empty={recipient === null ? 'Aucun véhicule à contacter.' : 'Aucun message échangé.'}
          onRetry={() => {
            void thread.refetch();
          }}
        />

        {count === 0 ? null : (
          <ul className="flex flex-col gap-[7px]">
            {messages.map((message) => (
              <Bubble key={message.id} message={message} />
            ))}
          </ul>
        )}

        <div ref={bottom} />
      </div>

      {mayWrite && recipient !== null ? (
        <>
          <div className="flex shrink-0 flex-wrap gap-1.5 border-t border-line px-3 pb-1 pt-[7px]">
            {QUICK_CODES.map((code) => (
              <button
                key={code}
                type="button"
                disabled={send.isPending}
                onClick={() => {
                  send.mutate(code);
                }}
                title={MESSAGE_CODE_LABELS[code]}
                className={cn(
                  'rounded border px-2 py-[3px] font-mono text-[11px] disabled:opacity-50',
                  code === 'RAS'
                    ? 'border-accent-soft text-accent-hi'
                    : code === 'MEDICAL'
                      ? 'border-alert/60 text-alert-ink'
                      : 'border-line-strong bg-raise text-khaki hover:border-khaki hover:text-ink',
                )}
              >
                {code}
              </button>
            ))}
          </div>

          <form
            className="flex shrink-0 gap-1.5 px-3 pb-2.5 pt-[7px]"
            onSubmit={(event) => {
              event.preventDefault();
              if (body.trim() !== '') send.mutate('LIBRE');
            }}
          >
            <input
              ref={input}
              type="text"
              value={body}
              onChange={(event) => {
                setBody(event.target.value);
              }}
              aria-label="Message libre à l’équipage"
              placeholder="Instruction à l’équipage…"
              className="min-w-0 flex-1 rounded-[5px] border border-line bg-input px-2.5 py-1.5 text-[13.5px] text-ink outline-none placeholder:text-ink-faint focus:border-accent"
            />
            <button
              type="submit"
              disabled={send.isPending || body.trim() === ''}
              className="rounded-[5px] border border-accent bg-accent-soft px-4 text-[13px] tracking-[1.5px] text-accent-hi hover:bg-accent hover:text-accent-ink disabled:opacity-50"
            >
              ENVOYER
            </button>
          </form>
        </>
      ) : null}

      {send.isError ? (
        <div className="px-3 pb-2">
          <Alert tone="error">{sendFailure(send.error)}</Alert>
        </div>
      ) : null}
    </Card>
  );
}
