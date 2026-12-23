import type { Severity } from '@sentinel/shared';

import { cn } from '../../lib/cn';
import { SEVERITY_LABELS } from '../../lib/labels';

/**
 * Apparence par sévérité (PRD.md §5).
 *
 * Le rouge ne descend pas en dessous d'`URGENTE` : « le rouge est réservé aux
 * alertes, jamais décoratif », et une console où quatre lignes sur cinq sont
 * rouges ne signale plus rien. `HAUTE` prend l'ambre — attention —, et les deux
 * dernières restent en encre : elles se lisent, elles n'interrompent pas.
 */
const TONES: Record<Severity, string> = {
  BASSE: 'border-line text-ink-faint',
  NORMALE: 'border-line text-ink-muted',
  HAUTE: 'border-warn/60 bg-warn/10 text-warn',
  URGENTE: 'border-alert bg-alert/15 text-alert font-medium',
};

/**
 * Étiquette de sévérité : le mot, toujours, et la couleur en plus.
 *
 * Jamais la couleur seule (PRD.md §5) — sur un écran mal calibré, en salle peu
 * éclairée, ou pour qui distingue mal le rouge de l'ambre, le mot est le seul
 * signal qui reste. La bordure joue le même rôle : elle donne une forme
 * distincte à `URGENTE` en niveaux de gris.
 */
export function SeverityBadge({ severity, className }: { severity: Severity; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center rounded border px-1.5 py-px text-[10px] uppercase tracking-wide',
        TONES[severity],
        className,
      )}
    >
      {SEVERITY_LABELS[severity]}
    </span>
  );
}
