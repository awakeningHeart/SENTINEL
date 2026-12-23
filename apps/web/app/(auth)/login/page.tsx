'use client';

import { loginSchema } from '@sentinel/shared';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import type { FormEvent } from 'react';

import { useSession } from '../../../components/session-provider';
import { Alert } from '../../../components/ui/alert';
import { Button } from '../../../components/ui/button';
import { Spinner } from '../../../components/ui/spinner';
import { TextField } from '../../../components/ui/text-field';
import { resolveDestination, safeNextPath } from '../../../lib/redirect';

/**
 * Écran de connexion (TASKS.md 7.2).
 *
 * Il ne décide de rien : la connexion est portée par le magasin de session, la
 * redirection par `resolveDestination`. Ce fichier n'est que la saisie, ses
 * messages, et l'aiguillage une fois la session ouverte.
 */
function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();

  const status = useSession((state) => state.status);
  const user = useSession((state) => state.user);
  const busy = useSession((state) => state.busy);
  const sessionError = useSession((state) => state.error);
  const signIn = useSession((state) => state.signIn);

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);

  const next = params.get('next');
  const justChanged = params.get('changed') === '1';

  useEffect(() => {
    // Une session déjà ouverte n'a rien à faire ici : rechargement d'un onglet
    // resté sur `/login`, ou lien de connexion cliqué deux fois.
    if (status === 'active' && user !== null) {
      router.replace(resolveDestination(user, next));
      return;
    }

    if (status === 'password-change-required') {
      // `next` est conservé à travers le changement imposé : après
      // reconnexion, l'opérateur retrouve l'écran qu'il visait.
      const safe = safeNextPath(next);
      router.replace(
        safe === null ? '/change-password' : `/change-password?next=${encodeURIComponent(safe)}`,
      );
    }
  }, [status, user, next, router]);

  function onSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();

    // Le même schéma que le serveur, donc la même normalisation : `Admin ` et
    // `admin` désignent le même compte, et envoyer les deux formes créerait
    // deux compteurs de verrouillage pour un seul utilisateur.
    const parsed = loginSchema.safeParse({ username, password });
    if (!parsed.success) {
      setFieldError('Nom de connexion et mot de passe sont requis.');
      return;
    }

    setFieldError(null);
    void signIn(parsed.data);
  }

  /*
   * Le formulaire n'apparaît que lorsqu'on sait qu'il est utile.
   *
   * `unknown` : la restauration est en cours. Afficher les champs pendant ce
   * temps ferait clignoter un formulaire de connexion devant quelqu'un qui a
   * déjà une session — le cas de l'onglet rechargé, c'est-à-dire le cas
   * courant. `active` et `password-change-required` : la redirection est
   * lancée, le formulaire n'a plus lieu d'être.
   *
   * Restent `anonymous` et `unreachable`, les deux seuls états où se
   * connecter veut dire quelque chose.
   */
  if (status !== 'anonymous' && status !== 'unreachable') {
    return <Spinner label="Ouverture de la session…" />;
  }

  const message = fieldError ?? sessionError;

  return (
    <form onSubmit={onSubmit} className="space-y-4" noValidate>
      <h1 className="text-sm font-medium text-ink">Connexion</h1>

      {justChanged ? (
        <Alert tone="success">
          Mot de passe modifié. Toutes les sessions ont été fermées : reconnectez-vous.
        </Alert>
      ) : null}

      {message === null ? null : <Alert tone="error">{message}</Alert>}

      <TextField
        label="Nom de connexion"
        name="username"
        autoComplete="username"
        autoFocus
        autoCapitalize="none"
        spellCheck={false}
        disabled={busy}
        value={username}
        onChange={(event) => {
          setUsername(event.target.value);
        }}
      />

      <TextField
        label="Mot de passe"
        name="password"
        type="password"
        autoComplete="current-password"
        disabled={busy}
        value={password}
        onChange={(event) => {
          setPassword(event.target.value);
        }}
      />

      <Button type="submit" variant="primary" disabled={busy} className="w-full">
        {busy ? 'Connexion…' : 'Se connecter'}
      </Button>

      <p className="text-xs text-ink-faint">
        Cinq échecs consécutifs verrouillent le compte pendant quinze minutes.
      </p>
    </form>
  );
}

export default function LoginPage() {
  // `useSearchParams` suspend au rendu statique : sans cette borne, la
  // construction échoue sur toute la page plutôt que sur ce seul fragment.
  return (
    <Suspense fallback={<Spinner label="Chargement…" />}>
      <LoginForm />
    </Suspense>
  );
}
