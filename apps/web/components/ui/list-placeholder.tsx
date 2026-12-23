'use client';

import type { ListState } from '../../lib/ui/list-state';
import { Alert } from './alert';
import { Button } from './button';
import { Spinner } from './spinner';

/**
 * Ce qu'un répertoire affiche quand il n'a rien à montrer (TASKS.md 7.14).
 *
 * Les trois cas ne se ressemblent pas et ne doivent pas se ressembler :
 *
 * - **chargement** — une attente, annoncée par `role="status"` : elle s'entend
 *   autant qu'elle se voit ;
 * - **échec** — une erreur, annoncée par `role="alert"`, **avec le geste qui la
 *   répare**. Une erreur sans bouton oblige à recharger la page, ce qui perd la
 *   sélection, les filtres et la vue ;
 * - **vide** — une phrase ordinaire, en encre atténuée. Ce n'est ni une attente
 *   ni une panne : c'est une information, et la présenter comme une alerte
 *   apprendrait à ignorer les alertes.
 *
 * Le composant ne décide de rien : l'état lui est donné par `listState`, qui
 * porte la règle — on ne dit « rien » que lorsqu'on sait.
 */
export function ListPlaceholder({
  state,
  loading = 'Chargement…',
  failure,
  empty,
  onRetry,
  action,
}: {
  state: ListState;
  /** Ce qu'on attend, en une phrase. */
  loading?: string;
  /** Ce qui n'a pas pu être chargé. */
  failure: string;
  /** Ce qu'il n'y a pas, dit sans dramatiser. */
  empty: string;
  onRetry?: () => void;
  /** Bouton proposé sur un répertoire vide — « dessinez-en une », par exemple. */
  action?: React.ReactNode;
}) {
  if (state === 'garni') return null;

  if (state === 'chargement') {
    return (
      <div className="p-3">
        <Spinner label={loading} />
      </div>
    );
  }

  if (state === 'echec') {
    return (
      <div className="p-2">
        <Alert tone="error">
          <span className="block">{failure}</span>
          {onRetry === undefined ? null : (
            <Button size="sm" variant="secondary" className="mt-1.5" onClick={onRetry}>
              Réessayer
            </Button>
          )}
        </Alert>
      </div>
    );
  }

  return (
    <div className="space-y-2 p-3">
      <p className="text-xs text-ink-muted">{empty}</p>
      {action}
    </div>
  );
}
