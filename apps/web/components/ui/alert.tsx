import type { ReactNode } from 'react';

import { cn } from '../../lib/cn';

export type AlertTone = 'error' | 'info' | 'success';

/**
 * Chaque ton porte une forme en plus de sa couleur.
 *
 * PRD.md §5 : « la couleur n'est jamais le seul porteur d'information ». Sur
 * un écran mal calibré, en plein soleil, ou pour un opérateur qui distingue mal
 * le rouge du vert, c'est le seul signal qui reste.
 */
const TONES: Record<AlertTone, { readonly className: string; readonly mark: string }> = {
  error: { className: 'border-alert/60 bg-alert/10 text-alert', mark: '!' },
  info: { className: 'border-line bg-elevated text-ink-muted', mark: 'i' },
  success: { className: 'border-ok/60 bg-ok/10 text-ok', mark: '✓' },
};

export function Alert({
  tone,
  children,
  className,
}: {
  tone: AlertTone;
  children: ReactNode;
  className?: string;
}) {
  const { className: toneClass, mark } = TONES[tone];

  return (
    <div
      // Une erreur interrompt, une information attend le prochain silence :
      // `alert` est annoncé immédiatement, `status` poliment.
      role={tone === 'error' ? 'alert' : 'status'}
      className={cn(
        'flex items-start gap-2 rounded border px-3 py-2 text-xs',
        toneClass,
        className,
      )}
    >
      <span
        aria-hidden="true"
        className="mt-px flex size-4 shrink-0 items-center justify-center rounded-full border border-current font-mono text-[10px] leading-none"
      >
        {mark}
      </span>
      <span>{children}</span>
    </div>
  );
}
