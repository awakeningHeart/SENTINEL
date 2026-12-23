import { Spinner } from '../../components/ui/spinner';

/**
 * Attente entre les écrans de session (connexion, changement de mot de
 * passe imposé) — même mécanisme que `(app)/loading.tsx`, borné cette fois
 * sous `AuthLayout` : la carte « SENTINEL » reste affichée, seul le
 * formulaire est remplacé le temps du prochain segment.
 */
export default function Loading() {
  return (
    <div className="flex min-h-32 items-center justify-center">
      <Spinner label="Chargement…" />
    </div>
  );
}
