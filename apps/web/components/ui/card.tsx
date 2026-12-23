import type { ReactNode } from 'react';

import { cn } from '../../lib/cn';

/**
 * Le conteneur de tout l'écran (design SITAC v2, § « Conteneur card »).
 *
 * Six exemplaires sur le tableau de bord, et un par panneau ailleurs. La carte
 * est **presque** opaque — 94 % — pour laisser deviner le camouflage sous elle :
 * c'est ce qui donne sa profondeur à l'écran, et c'est perdu si l'on remplace
 * par un aplat.
 *
 * `min-h-0` n'est pas décoratif : sans lui, un enfant qui défile pousse la
 * carte hors de la grille au lieu de défiler à l'intérieur.
 */
export function Card({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <section
      className={cn(
        'flex min-h-0 flex-col overflow-hidden rounded-lg border border-line bg-surface',
        className,
      )}
    >
      {children}
    </section>
  );
}

/**
 * En-tête de carte : un titre en majuscules espacées, une icône, et parfois un
 * lien poussé à droite.
 *
 * Le titre est un `h2` et non un `div` : la barre kaki est ce qui structure la
 * page pour un lecteur d'écran comme pour l'œil. Le `letter-spacing` de 2 px
 * vient du design — sur une condensée, c'est lui qui rend les majuscules
 * lisibles au lieu d'un bloc compact.
 */
export function CardHeader({
  title,
  icon,
  count,
  action,
  className,
}: {
  title: string;
  icon?: ReactNode;
  /** Compteur discret collé au titre — `(4/12)` sur la liste des véhicules. */
  count?: ReactNode;
  /** Lien ou pastille poussé à droite. */
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex shrink-0 items-center gap-2 border-b border-line bg-head px-3 py-2',
        className,
      )}
    >
      {icon}
      <h2 className="text-[13.5px] font-semibold tracking-[2px] text-ink">{title}</h2>
      {count === undefined ? null : (
        <span className="font-mono text-[12px] text-ink-muted">{count}</span>
      )}
      {action === undefined ? null : <div className="ml-auto flex items-center">{action}</div>}
    </div>
  );
}

/** Lien texte d'en-tête — « VOIR TOUT ». Un bouton, parce qu'il agit. */
export function CardAction({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="text-[12px] tracking-[1.5px] text-khaki hover:text-ink"
    >
      {children}
    </button>
  );
}
