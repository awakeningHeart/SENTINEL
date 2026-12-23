import { cn } from '../../lib/cn';

/** Hauteurs des quatre barres, en pixels. Reprises du design. */
const HEIGHTS = [4, 7, 10, 12] as const;

/**
 * Indicateur de liaison à quatre barres.
 *
 * Il redit ce que la pastille de couleur dit déjà, et c'est le but : la couleur
 * seule ne porte jamais une information (PRD.md §5). Un opérateur qui ne
 * distingue pas le vert de l'ambre compte les barres.
 *
 * `filled` et `tone` viennent ensemble de l'appelant plutôt que d'être dérivés
 * l'un de l'autre : le statut de communication et le statut d'un véhicule
 * remplissent les mêmes barres pour des raisons différentes.
 */
export function SignalBars({
  filled,
  tone,
  label,
  className,
}: {
  /** Nombre de barres allumées, de 0 à 4. */
  filled: number;
  tone: 'ok' | 'warn' | 'alert' | 'idle';
  /** Ce que l'indicateur signifie, pour qui ne voit pas les barres. */
  label: string;
  className?: string;
}) {
  const fill = {
    ok: 'bg-ok',
    warn: 'bg-warn',
    alert: 'bg-alert',
    idle: 'bg-idle',
  }[tone];

  return (
    <span
      role="img"
      aria-label={label}
      className={cn('inline-flex h-3 items-end gap-[1.5px]', className)}
    >
      {HEIGHTS.map((height, index) => (
        <span
          key={height}
          aria-hidden="true"
          style={{ height }}
          className={cn('w-[3px] rounded-[1px]', index < filled ? fill : 'bg-idle/45')}
        />
      ))}
    </span>
  );
}
