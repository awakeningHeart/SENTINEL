import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';

import { Providers } from '../components/providers';
import { RouteProgress } from '../components/shell/route-progress';
import './globals.css';

export const metadata: Metadata = {
  title: 'SENTINEL',
  description: 'Suivi de flotte et image opérationnelle commune',
};

export const viewport: Viewport = {
  // Le thème sombre est le défaut du document lui-même : le navigateur peint
  // ses propres surfaces (barres de défilement, champs) dans le bon ton dès
  // le premier octet, sans attendre le JavaScript.
  colorScheme: 'dark light',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="fr">
      {/* `suppressHydrationWarning` : le thème clair pose une classe sur
          `<html>` après le montage (voir `ThemeProvider`), ce que React
          signalerait sinon comme une divergence avec le rendu serveur. */}
      <body suppressHydrationWarning>
        {/* Hors de `Providers` : elle n'a besoin ni du client de requêtes, ni
            du thème, ni de la session — seulement du chemin courant. */}
        <RouteProgress />
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
