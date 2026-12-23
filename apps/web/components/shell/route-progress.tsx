'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useRef } from 'react';

import { cn } from '../../lib/cn';
import { useNavProgress } from '../../lib/nav/progress';

/**
 * Barre de progression de navigation — le filet que `(app)/loading.tsx` et
 * `(auth)/loading.tsx` ne suffisent pas à tendre.
 *
 * Ces deux fichiers posent une limite Suspense pour l'écran de destination,
 * mais l'App Router garde l'écran courant affiché tant que le suivant n'est
 * pas prêt (pour ne pas faire clignoter l'interface sur un lien déjà en
 * cache) — vérifié à la main : sur un segment jamais visité, encore à
 * compiler, l'écran de départ reste immobile plusieurs secondes sans que
 * leur repli n'apparaisse une seule fois. Un clic pris en compte doit se
 * voir tout de suite, pas seulement une fois la page suivante arrivée.
 *
 * Deux détecteurs, faute d'un événement de navigation natif dans l'App
 * Router :
 *
 * - **Départ** : un clic simple, sans modificateur, sur un lien interne
 *   démarre la barre. Capturé au niveau du document plutôt que sur chaque
 *   `<Link>` : la barre de navigation, le bandeau d'alerte et l'écran flotte
 *   en profitent tous sans qu'aucun n'ait eu à changer.
 * - **Arrivée** : le chemin rendu par `usePathname()` change — le seul
 *   signal fiable qu'un nouveau segment a été commis.
 *
 * La fiche véhicule (`VehicleCard`) navigue par `router.push`, pas par un
 * lien : elle démarre la barre elle-même, à l'endroit de l'appel.
 *
 * Montée une seule fois, à la racine (`app/layout.tsx`) — pas séparément
 * dans `(app)` et `(auth)` : la bascule connexion → console doit elle aussi
 * se signaler, et un composant remonté à chaque navigation perdrait son
 * propre état.
 */
export function RouteProgress() {
  const pending = useNavProgress((state) => state.pending);
  const start = useNavProgress((state) => state.start);
  const finish = useNavProgress((state) => state.finish);

  const pathname = usePathname();
  const previousPathname = useRef(pathname);

  useEffect(() => {
    if (pathname !== previousPathname.current) {
      previousPathname.current = pathname;
      finish();
    }
  }, [pathname, finish]);

  useEffect(() => {
    function onClick(event: MouseEvent): void {
      // Ouverture dans un nouvel onglet, glisser-déposer, menu contextuel :
      // aucun de ces gestes ne quitte la page courante.
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

      const anchor = (event.target as Element).closest('a');
      if (anchor === null || anchor.target === '_blank' || anchor.hasAttribute('download')) return;

      let url: URL;
      try {
        url = new URL(anchor.href, window.location.href);
      } catch {
        return;
      }

      // Origine différente (lien externe) ou même page (le lien d'évitement
      // vers `#contenu`, ou l'entrée déjà active de la barre de navigation) :
      // aucun des deux ne déclenche de nouveau segment à attendre.
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname) return;

      start();
    }

    document.addEventListener('click', onClick, { capture: true });
    return () => {
      document.removeEventListener('click', onClick, { capture: true });
    };
  }, [start]);

  useEffect(() => {
    if (!pending) return;

    // Filet de sécurité : un retour arrière pendant le chargement, ou un
    // lien dont la navigation échoue silencieusement, ne doit pas laisser la
    // barre courir indéfiniment.
    const timeout = window.setTimeout(finish, 10_000);
    return () => {
      window.clearTimeout(timeout);
    };
  }, [pending, finish]);

  return (
    <div
      // Purement visuel : la page de départ reste affichée et valide pendant
      // toute l'attente (voir plus haut), rien n'est perdu pour qui ne la voit
      // pas.
      aria-hidden="true"
      className={cn(
        'pointer-events-none fixed inset-x-0 top-0 z-[9999] h-[2px] origin-left bg-accent',
        pending ? 'opacity-100' : 'opacity-0',
      )}
      style={{
        transform: pending ? 'scaleX(0.9)' : 'scaleX(0)',
        // Longue à l'aller, immédiate au retour : la barre progresse comme si
        // elle ne savait jamais quand la page va arriver (elle ne le sait
        // pas), et s'efface d'un coup une fois la destination commise —
        // `globals.css` réduit ces deux durées à néant sous
        // `prefers-reduced-motion`.
        transitionProperty: 'transform, opacity',
        transitionDuration: pending ? '8s, 150ms' : '0s, 200ms',
        transitionTimingFunction: 'cubic-bezier(0.1, 0.7, 1, 0.9)',
      }}
    />
  );
}
