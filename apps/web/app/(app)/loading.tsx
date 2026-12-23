import { Spinner } from '../../components/ui/spinner';

/**
 * Attente entre deux écrans applicatifs.
 *
 * Convention Next.js : ce fichier borne `{children}` dans une limite Suspense
 * posée au niveau du groupe de routes, donc *sous* `AppShell` (rendu par
 * `SessionGate`, lui-même dans `layout.tsx`). Concrètement, le cadre —
 * en-tête, barre de navigation, bandeau d'état — reste affiché et réactif
 * pendant qu'on change d'écran ; seule la zone de contenu montre l'attente,
 * le temps que le prochain segment (JS + éventuelle réponse serveur) arrive.
 *
 * Sans ce fichier, une navigation vers un segment pas encore mis en cache
 * laissait la zone de contenu vide un instant, sans rien pour dire qu'elle se
 * charge — la même chose que corrige déjà `ListPlaceholder` pour l'attente
 * des données *dans* un écran, ici pour l'attente *entre* deux écrans.
 */
export default function Loading() {
  return (
    <div className="flex h-full min-h-64 items-center justify-center">
      <Spinner label="Chargement de la page…" />
    </div>
  );
}
