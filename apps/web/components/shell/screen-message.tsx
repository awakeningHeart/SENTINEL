import type { ReactNode } from 'react';

/**
 * Écran plein occupé par un seul message.
 *
 * Sert aux états qui ne sont pas la page demandée : attente, serveur
 * injoignable, accès refusé. Toujours un titre, une explication et — quand
 * quelque chose peut être tenté — une action. Un écran d'attente sans texte
 * et un écran d'erreur sans issue sont les deux façons de laisser un opérateur
 * sans rien à faire (PRD.md §5, tâche 7.14).
 */
export function ScreenMessage({
  title,
  description,
  action,
  tone = 'neutral',
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  tone?: 'neutral' | 'warn';
}) {
  return (
    <div
      className="flex h-full min-h-64 flex-col items-center justify-center gap-3 bg-base px-6 text-center"
      // Ces écrans remplacent le contenu attendu : l'annoncer poliment plutôt
      // que de laisser un lecteur d'écran sur la page précédente.
      role="status"
      aria-live="polite"
    >
      <h1
        className={
          tone === 'warn' ? 'text-base font-medium text-warn' : 'text-base font-medium text-ink'
        }
      >
        {title}
      </h1>
      {description === undefined ? null : (
        <p className="max-w-md text-sm text-ink-muted">{description}</p>
      )}
      {action}
    </div>
  );
}
