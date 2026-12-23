'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useEffect } from 'react';
import type { ReactNode } from 'react';

import { navigationFor } from '../../lib/nav';
import { useSession } from '../session-provider';
import { Button } from '../ui/button';
import { Spinner } from '../ui/spinner';
import { AppShell } from './app-shell';
import { ScreenMessage } from './screen-message';

/**
 * Garde de session des pages applicatives.
 *
 * Elle ne protège **rien** : le serveur refuse déjà tout appel sans jeton
 * valide, et c'est lui qui compte (SECURITY.md §3). Son rôle est de conduire
 * l'opérateur au bon endroit — écran de connexion, changement de mot de passe
 * imposé, ou attente pendant que la session se restaure — plutôt que de le
 * laisser devant une page qui se remplira d'erreurs 401.
 *
 * Les cinq états de session mènent à cinq écrans distincts, et aucun n'est
 * confondu avec un autre : c'est tout l'intérêt de les avoir séparés.
 */
export function SessionGate({ children }: { children: ReactNode }) {
  const status = useSession((state) => state.status);
  const user = useSession((state) => state.user);
  const restore = useSession((state) => state.restore);
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (status === 'anonymous') {
      // `next` conserve la destination : après reconnexion, l'opérateur
      // revient sur l'écran qu'il regardait, pas sur la page d'accueil.
      router.replace(`/login?next=${encodeURIComponent(pathname)}`);
      return;
    }

    if (status === 'password-change-required') {
      router.replace('/change-password');
    }
  }, [status, pathname, router]);

  if (status === 'unreachable') {
    return (
      <ScreenMessage
        tone="warn"
        title="Serveur injoignable"
        description="Le poste n'a pas obtenu de réponse. La session n'est pas perdue pour autant : elle sera reprise dès que le lien reviendra."
        action={
          <Button
            variant="secondary"
            onClick={() => {
              void restore();
            }}
          >
            Réessayer
          </Button>
        }
      />
    );
  }

  // `anonymous` et `password-change-required` sont en cours de redirection :
  // afficher l'écran d'attente plutôt que le contenu, qui n'a pas de session.
  if (status !== 'active' || user === null) {
    return (
      <ScreenMessage title="SENTINEL" description="Ouverture de la session…" action={<Spinner />} />
    );
  }

  const reachable = navigationFor(user).some(
    (entry) => pathname === entry.href || pathname.startsWith(`${entry.href}/`),
  );

  if (!reachable) {
    return (
      <AppShell user={user}>
        <ScreenMessage
          tone="warn"
          title="Accès refusé"
          description="Votre rôle ne donne pas accès à cette page. Les destinations autorisées figurent dans la barre de navigation."
        />
      </AppShell>
    );
  }

  return <AppShell user={user}>{children}</AppShell>;
}
