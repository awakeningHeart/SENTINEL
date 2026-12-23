'use client';

import type { SessionUser } from '@sentinel/shared';
import type { ReactNode } from 'react';

import { AlertBanner } from '../alerts/alert-banner';
import { CommandHeader } from './command-header';
import { NavRail } from './nav-rail';
import { StatusBar } from './status-bar';

/**
 * Cadre de l'application (design SITAC v2, § Layout global).
 *
 * Une grille de 76 px / reste / 58 px sur 216 px / reste, avec 10 px de marge et
 * de gouttière partout. C'est un **poste fixe** : sous 1280 × 820 la page
 * devient défilable plutôt que de s'écraser, et il n'existe aucun point de
 * rupture mobile. Écraser cet écran sur un téléphone reviendrait à en faire un
 * autre outil.
 *
 * Le `min-h-0` sur la zone de contenu n'est pas décoratif : la carte doit
 * pouvoir remplir sa cellule sans pousser la grille. Un `min-height` oublié sur
 * un enfant de grille suffit à ce qu'une carte de 100 % de hauteur déborde la
 * fenêtre — c'est le défaut le plus courant de ce genre de mise en page, et il
 * ne se voit qu'une fois la carte branchée.
 */
export function AppShell({ user, children }: { user: SessionUser; children: ReactNode }) {
  return (
    <div
      className="grid h-dvh min-h-[820px] min-w-[1280px] gap-2.5 p-2.5"
      style={{ gridTemplateRows: '76px 1fr 58px', gridTemplateColumns: '216px 1fr' }}
    >
      {/* Premier élément focalisable de la page : au clavier, on ne traverse
          pas sept entrées de navigation avant d'atteindre le contenu. */}
      <a
        href="#contenu"
        className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded focus:border focus:border-line-strong focus:bg-elevated focus:px-3 focus:py-2 focus:text-sm"
      >
        Aller au contenu
      </a>

      <div className="col-span-2">
        <CommandHeader user={user} />
      </div>

      <NavRail actor={user} />

      <main
        id="contenu"
        tabIndex={-1}
        className="grid min-h-0 min-w-0 grid-rows-[auto_1fr] gap-2.5"
      >
        {/* Sous l'en-tête et au-dessus du contenu : une alerte doit atteindre
            l'opérateur quel que soit l'écran qu'il regarde, et c'est justement
            quand il ne regarde pas la console qu'elle compte (PRD.md §2 F5).
            Il ne s'affiche que s'il y a quelque chose à traiter, et la carte
            reprend sa hauteur dès qu'il disparaît. */}
        <AlertBanner />
        <div className="min-h-0 min-w-0">{children}</div>
      </main>

      <div className="col-span-2">
        <StatusBar />
      </div>
    </div>
  );
}
