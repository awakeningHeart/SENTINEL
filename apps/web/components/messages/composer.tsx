'use client';

import { MESSAGE_BODY_MAX, MESSAGE_CODES, MESSAGE_PRIORITY } from '@sentinel/shared';
import type { MessageTarget } from '@sentinel/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { messageKeys, sendMessage } from '../../lib/api/messages';
import { cn } from '../../lib/cn';
import { MESSAGE_CODE_LABELS } from '../../lib/labels';
import { EMPTY_DRAFT, draftIssue, remaining, toInput } from '../../lib/messages/compose';
import type { Draft } from '../../lib/messages/compose';
import { sendFailure } from '../../lib/messages/errors';
import { useApiClient } from '../session-provider';
import { Alert } from '../ui/alert';
import { Button } from '../ui/button';
import { SeverityBadge } from '../ui/severity-badge';

/**
 * Composition d'un message (TASKS.md 7.9, PRD.md §2 F4).
 *
 * **Par code, pas par texte libre.** Les huit codes sont posés à plat, en
 * boutons : c'est un geste, pas une frappe, et c'est ce qui rend la messagerie
 * utilisable d'une main sur un poste de veille. Le champ de texte n'apparaît que
 * pour `LIBRE` — le seul code qui en porte un —, ce qui évite d'avoir à
 * expliquer pourquoi le texte accompagnant un `RENFORT` n'est arrivé nulle part.
 *
 * **La priorité est affichée, jamais choisie.** Elle vient du code (PRD.md §2
 * F4) ; la montrer sous les boutons dit à l'opérateur ce que son message
 * déclenchera à l'autre bout, sans lui laisser croire qu'il peut en décider.
 *
 * Une **diffusion demande une confirmation explicite** (PRD.md §5) : elle
 * atteint des équipages qui ne peuvent pas la refuser, et elle est journalisée
 * au nom de son auteur.
 */
export function Composer({
  target,
  confirmation,
  hint,
}: {
  target: MessageTarget;
  /** Vrai pour une diffusion : l'envoi passe par une confirmation explicite. */
  confirmation: boolean;
  /** Phrase rappelant qui recevra le message. */
  hint: string;
}) {
  const client = useApiClient();
  const queryClient = useQueryClient();

  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [confirming, setConfirming] = useState(false);

  const send = useMutation({
    mutationFn: () => {
      const input = toInput(draft, target);
      if (input === null) throw new Error('message incomplet');

      return sendMessage(client, input);
    },
    onSuccess() {
      setDraft(EMPTY_DRAFT);
      setConfirming(false);
      // Le fil, la colonne et la fiche véhicule lisent le même message : tout
      // ce qui porte des messages est rechargé, plutôt que trois clés à tenir
      // à jour une par une.
      void queryClient.invalidateQueries({ queryKey: messageKeys.all });
    },
  });

  const issue = draftIssue(draft);
  const blocked = issue !== null || send.isPending;
  const left = remaining(draft);

  return (
    <div className="shrink-0 space-y-2 border-t border-line p-2.5">
      <p className="text-[11px] text-ink-faint">{hint}</p>

      <div className="flex flex-wrap gap-1.5">
        {MESSAGE_CODES.map((code) => (
          <button
            key={code}
            type="button"
            aria-pressed={draft.code === code}
            disabled={send.isPending}
            onClick={() => {
              setConfirming(false);
              setDraft((current) =>
                // Changer de code efface le texte : il appartenait au message
                // libre, et le garder l'enverrait avec un code qui le refuse.
                code === 'LIBRE' ? { code, body: current.body } : { code, body: '' },
              );
            }}
            className={cn(
              'rounded border px-2 py-1 text-xs transition-colors disabled:opacity-60',
              draft.code === code
                ? 'border-accent bg-accent-soft text-ink'
                : 'border-line text-ink-muted hover:border-line-strong hover:text-ink',
            )}
          >
            {MESSAGE_CODE_LABELS[code]}
          </button>
        ))}
      </div>

      {draft.code === null ? null : (
        <p className="flex items-center gap-1.5 text-[11px] text-ink-faint">
          Priorité portée par le code : <SeverityBadge severity={MESSAGE_PRIORITY[draft.code]} />
        </p>
      )}

      {draft.code === 'LIBRE' ? (
        <div className="space-y-1">
          <label className="sr-only" htmlFor="message-libre">
            Texte du message libre
          </label>
          <textarea
            id="message-libre"
            value={draft.body}
            rows={2}
            // Le compteur reste la seule borne visible : `maxLength` couperait
            // la frappe sans expliquer, et un texte tronqué en silence est pire
            // qu'un refus.
            disabled={send.isPending}
            onChange={(event) => {
              const { value } = event.target;
              setDraft((current) => ({ ...current, body: value }));
            }}
            placeholder={`Deux cents caractères au plus.`}
            className="w-full rounded border border-line bg-elevated px-2 py-1 text-xs text-ink placeholder:text-ink-faint disabled:opacity-60"
          />
          <p
            className={cn(
              'text-right text-[11px] tabular-nums',
              left < 0 ? 'text-alert' : 'text-ink-faint',
            )}
          >
            {left} / {MESSAGE_BODY_MAX}
          </p>
        </div>
      ) : null}

      {issue === null ? null : <Alert tone="info">{issue}</Alert>}
      {send.isError ? <Alert tone="error">{sendFailure(send.error)}</Alert> : null}

      {confirming ? (
        <div className="space-y-1.5 rounded border border-warn/60 bg-warn/10 p-2">
          <p className="text-xs text-warn">
            Ce message partira à toute votre unité et à ses sous-unités. La diffusion est
            journalisée à votre nom.
          </p>
          <div className="flex gap-1.5">
            <Button
              size="sm"
              variant="primary"
              disabled={blocked}
              onClick={() => {
                send.mutate();
              }}
            >
              {send.isPending ? 'Diffusion…' : 'Confirmer la diffusion'}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={send.isPending}
              onClick={() => {
                setConfirming(false);
              }}
            >
              Annuler
            </Button>
          </div>
        </div>
      ) : (
        <Button
          variant="primary"
          size="sm"
          disabled={blocked}
          onClick={() => {
            if (confirmation) setConfirming(true);
            else send.mutate();
          }}
        >
          {send.isPending ? 'Envoi…' : confirmation ? 'Diffuser…' : 'Envoyer'}
        </Button>
      )}
    </div>
  );
}
