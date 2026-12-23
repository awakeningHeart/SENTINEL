import { cn } from '../../lib/cn';

/**
 * Indicateur d'attente.
 *
 * `role="status"` avec un libellé : l'attente doit s'entendre autant qu'elle
 * se voit (PRD.md §5). L'animation est neutralisée par la règle
 * `prefers-reduced-motion` de `globals.css` — le cercle reste alors visible,
 * simplement immobile.
 */
export function Spinner({
  label = 'Chargement',
  className,
}: {
  label?: string;
  className?: string;
}) {
  return (
    <span role="status" className={cn('inline-flex items-center gap-2 text-ink-muted', className)}>
      <span
        aria-hidden="true"
        className="size-4 animate-spin rounded-full border-2 border-line-strong border-t-accent"
      />
      <span className="text-xs">{label}</span>
    </span>
  );
}
