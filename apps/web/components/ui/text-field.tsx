'use client';

import { forwardRef, useId } from 'react';
import type { InputHTMLAttributes } from 'react';

import { cn } from '../../lib/cn';

export type TextFieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'id'> & {
  readonly label: string;
  /** Motif du refus. Sa présence suffit à marquer le champ comme invalide. */
  readonly error?: string | undefined;
  /** Règle à respecter, affichée en permanence — pas seulement après l'échec. */
  readonly hint?: string | undefined;
};

/**
 * Libellé, saisie, aide et erreur, câblés ensemble.
 *
 * Le câblage est la raison d'être du composant : `id`, `aria-describedby` et
 * `aria-invalid` doivent se correspondre, et c'est exactement ce qu'on oublie
 * en écrivant le balisage à la main sur chaque formulaire. Un message d'erreur
 * qui n'est pas rattaché à sa saisie n'existe pas pour un lecteur d'écran —
 * l'opérateur entend « champ vide » et rien d'autre (PRD.md §5).
 *
 * L'erreur est également signalée par le texte et la bordure, jamais par la
 * seule couleur.
 */
export const TextField = forwardRef<HTMLInputElement, TextFieldProps>(function TextField(
  { label, error, hint, className, ...props },
  ref,
) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;

  const describedBy = [hint === undefined ? null : hintId, error === undefined ? null : errorId]
    .filter((value): value is string => value !== null)
    .join(' ');

  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-xs font-medium text-ink-muted">
        {label}
      </label>

      <input
        ref={ref}
        id={id}
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={describedBy === '' ? undefined : describedBy}
        className={cn(
          'h-9 w-full rounded border bg-elevated px-3 text-sm text-ink',
          'placeholder:text-ink-faint',
          'disabled:cursor-not-allowed disabled:opacity-60',
          error === undefined ? 'border-line' : 'border-alert',
          className,
        )}
        {...props}
      />

      {hint === undefined ? null : (
        <p id={hintId} className="text-xs text-ink-faint">
          {hint}
        </p>
      )}

      {error === undefined ? null : (
        <p id={errorId} className="text-xs text-alert">
          {error}
        </p>
      )}
    </div>
  );
});
