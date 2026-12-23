import { clsx } from 'clsx';
import type { ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/**
 * Concatène des classes en laissant la dernière l'emporter.
 *
 * `clsx` gère les conditions, `twMerge` résout les conflits : sans lui,
 * `cn('px-3', 'px-6')` produirait deux règles de même spécificité dont
 * l'ordre dépend de la feuille compilée, pas de l'appel. C'est le helper
 * qu'attendent les composants shadcn/ui.
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
