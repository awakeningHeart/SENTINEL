'use client';

import { forwardRef } from 'react';
import type { ButtonHTMLAttributes } from 'react';

import { cn } from '../../lib/cn';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md';

/**
 * Variantes écrites en clair plutôt qu'avec `class-variance-authority`.
 *
 * Quatre variantes et deux tailles : une table suffit, et elle ajoute une
 * dépendance de moins à maintenir. Le `cn()` de shadcn/ui, lui, est
 * indispensable — c'est lui qui fait qu'une classe passée à l'appel l'emporte
 * sur celle de la variante.
 */
const VARIANTS: Record<ButtonVariant, string> = {
  primary: 'bg-accent text-accent-ink hover:brightness-110',
  secondary: 'bg-elevated text-ink border border-line hover:border-line-strong',
  ghost: 'text-ink-muted hover:bg-elevated hover:text-ink',
  /*
   * Rouge, donc réservé (PRD.md §5) : une action destructrice ou diffusée,
   * pas un bouton d'accent. Il porte une bordure en plus de sa couleur — la
   * couleur ne doit jamais être seule à porter l'information.
   */
  danger: 'bg-alert/15 text-alert border border-alert/60 hover:bg-alert/25',
};

const SIZES: Record<ButtonSize, string> = {
  sm: 'h-7 px-2.5 text-xs gap-1.5',
  md: 'h-9 px-3.5 text-sm gap-2',
};

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  readonly variant?: ButtonVariant;
  readonly size?: ButtonSize;
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant = 'secondary', size = 'md', type = 'button', ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      // `type` par défaut à `button` : un `<button>` sans type vaut `submit`,
      // et un bouton d'action posé dans un formulaire l'enverrait.
      type={type}
      className={cn(
        'inline-flex items-center justify-center rounded font-medium',
        'transition-colors disabled:cursor-not-allowed disabled:opacity-50',
        VARIANTS[variant],
        SIZES[size],
        className,
      )}
      {...props}
    />
  );
});
