import type { ReactNode } from 'react';

/**
 * Cadre des écrans de session : connexion, changement de mot de passe imposé.
 *
 * Aucune navigation, aucune identité affichée — il n'y a pas encore de session
 * à laquelle les rattacher. C'est la raison d'être du groupe de routes séparé.
 */
export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-dvh flex-col items-center justify-center bg-base px-4">
      <div className="w-full max-w-sm rounded-lg border border-line bg-surface p-6 shadow-lg">
        <div className="mb-6 space-y-1">
          <div className="font-mono text-sm font-semibold tracking-widest text-ink">SENTINEL</div>
          <div className="text-xs text-ink-faint">
            Suivi de flotte et image opérationnelle commune
          </div>
        </div>
        {children}
      </div>
    </div>
  );
}
