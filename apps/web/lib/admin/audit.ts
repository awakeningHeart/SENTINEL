import type { AuditAction } from '@sentinel/shared';

import { AUDIT_ACTION_LABELS } from '../labels';

/**
 * Lecture d'une ligne de journal (TASKS.md 7.13, SECURITY.md §6).
 *
 * Deux fonctions pures, sorties du composant pour être éprouvées : ce sont
 * elles qui décident de ce qu'un relecteur d'incident verra, des mois après les
 * faits, et leur défaut serait invisible à l'écran — une ligne qui manque, un
 * détail rendu « [object Object] ».
 */

/**
 * Le libellé d'une action, ou l'action elle-même.
 *
 * La colonne `action` est un `text` **exprès** : le journal doit pouvoir
 * accueillir un événement d'une version plus récente que l'écran qui le lit.
 * Afficher le code brut est laid mais juste ; faire disparaître la ligne serait
 * pire, puisque c'est justement après une mise à jour qu'on relit un journal.
 */
export function auditLabel(action: string): string {
  return AUDIT_ACTION_LABELS[action as AuditAction] ?? action;
}

/** Rend une valeur de métadonnée lisible, quelle que soit sa forme. */
function show(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);

  // Un objet imbriqué rendu par `String()` donnerait « [object Object] », ce qui
  // n'apprend rien à personne.
  return JSON.stringify(value) ?? '';
}

/**
 * Ce que la métadonnée dit, en une ligne.
 *
 * Elle est **libre par action** — un schéma commun serait faux dès la deuxième —
 * et c'est elle qui porte le « quoi » : quelle zone, quel format d'export, quel
 * préfixe de clé. La rendre en compact permet de le retrouver sans ouvrir la
 * base.
 *
 * Les valeurs vides sont écartées : un journal où la moitié des colonnes disent
 * « rien » se parcourt moins bien qu'un journal court.
 */
export function summarizeMetadata(metadata: unknown): string {
  if (metadata === null || metadata === undefined) return '';
  if (typeof metadata !== 'object') return show(metadata);

  return Object.entries(metadata as Record<string, unknown>)
    .filter(([, value]) => value !== null && value !== '' && value !== undefined)
    .map(([key, value]) => {
      const rendered = Array.isArray(value) ? value.map(show).join(', ') : show(value);

      return `${key} : ${rendered}`;
    })
    .filter((entry) => !entry.endsWith(' : '))
    .join(' · ');
}
