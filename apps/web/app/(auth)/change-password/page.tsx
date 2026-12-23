'use client';

import {
  PASSWORD_MIN_LENGTH,
  checkPassword,
  createChangePasswordSchema,
  rejectionMessage,
} from '@sentinel/shared';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import type { FormEvent } from 'react';

import { useSession } from '../../../components/session-provider';
import { Alert } from '../../../components/ui/alert';
import { Button } from '../../../components/ui/button';
import { Spinner } from '../../../components/ui/spinner';
import { TextField } from '../../../components/ui/text-field';
import { safeNextPath } from '../../../lib/redirect';

const POLICY_HINT = `${PASSWORD_MIN_LENGTH} caractères minimum, ni trop répétitif, ni trop courant, sans le nom de connexion.`;

type Errors = {
  currentPassword?: string;
  newPassword?: string;
  confirmation?: string;
  form?: string;
};

/**
 * Changement de mot de passe (TASKS.md 7.2).
 *
 * Imposé à la première connexion : les six comptes du seed portent
 * `mustChangePassword` (SECURITY.md §1), et la garde de session y conduit sans
 * laisser d'autre issue que la déconnexion.
 *
 * La politique est vérifiée ici **avec le schéma du serveur**, pas avec une
 * copie approchée. L'intérêt n'est pas la sécurité — le serveur revérifie tout
 * — mais le délai : un refus après un aller-retour, sur un lien lent, se
 * confond avec une panne.
 */
function ChangePasswordForm() {
  const router = useRouter();
  const params = useSearchParams();

  const status = useSession((state) => state.status);
  const user = useSession((state) => state.user);
  const busy = useSession((state) => state.busy);
  const changePassword = useSession((state) => state.changePassword);
  const signOut = useSession((state) => state.signOut);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [touched, setTouched] = useState(false);
  const [errors, setErrors] = useState<Errors>({});

  const next = safeNextPath(params.get('next'));

  useEffect(() => {
    if (status === 'anonymous') {
      router.replace(next === null ? '/login' : `/login?next=${encodeURIComponent(next)}`);
    }
  }, [status, next, router]);

  if (status === 'unknown' || status === 'anonymous' || user === null) {
    return <Spinner label="Vérification de la session…" />;
  }

  /** Refus de la politique, montré dès que le champ a été quitté une fois. */
  const liveIssue =
    touched && newPassword !== ''
      ? (() => {
          const rejection = checkPassword(newPassword, user.username);
          return rejection === null ? undefined : rejectionMessage(rejection);
        })()
      : undefined;

  function onSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();

    if (confirmation !== newPassword) {
      setErrors({ confirmation: 'la confirmation ne correspond pas' });
      return;
    }

    const parsed = createChangePasswordSchema(user?.username).safeParse({
      currentPassword,
      newPassword,
    });

    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const message = issue?.message ?? 'saisie refusée';
      setErrors(
        issue?.path[0] === 'currentPassword'
          ? { currentPassword: message }
          : { newPassword: message },
      );
      return;
    }

    setErrors({});

    void changePassword(parsed.data).then((result) => {
      if (result.ok) {
        // Le serveur a révoqué toutes les sessions, celle-ci comprise : il n'y
        // a rien à rattraper, seulement à se reconnecter.
        const query = new URLSearchParams({ changed: '1' });
        if (next !== null) query.set('next', next);
        router.replace(`/login?${query.toString()}`);
        return;
      }

      if (result.field === 'currentPassword') {
        setErrors({ currentPassword: result.message });
      } else if (result.field === 'newPassword') {
        setErrors({ newPassword: result.message });
      } else {
        setErrors({ form: result.message });
      }
    });
  }

  const imposed = status === 'password-change-required';

  return (
    <form onSubmit={onSubmit} className="space-y-4" noValidate>
      <h1 className="text-sm font-medium text-ink">Changement de mot de passe</h1>

      <Alert tone={imposed ? 'error' : 'info'}>
        {imposed
          ? "Ce compte doit changer de mot de passe avant d'accéder à la console."
          : 'Toutes vos sessions seront fermées, y compris celle-ci.'}
      </Alert>

      {errors.form === undefined ? null : <Alert tone="error">{errors.form}</Alert>}

      <TextField
        label="Mot de passe actuel"
        name="currentPassword"
        type="password"
        autoComplete="current-password"
        autoFocus
        disabled={busy}
        error={errors.currentPassword}
        value={currentPassword}
        onChange={(event) => {
          setCurrentPassword(event.target.value);
        }}
      />

      <TextField
        label="Nouveau mot de passe"
        name="newPassword"
        type="password"
        autoComplete="new-password"
        disabled={busy}
        hint={POLICY_HINT}
        error={errors.newPassword ?? liveIssue}
        value={newPassword}
        onChange={(event) => {
          setNewPassword(event.target.value);
        }}
        onBlur={() => {
          setTouched(true);
        }}
      />

      <TextField
        label="Confirmation"
        name="confirmation"
        type="password"
        autoComplete="new-password"
        disabled={busy}
        error={errors.confirmation}
        value={confirmation}
        onChange={(event) => {
          setConfirmation(event.target.value);
        }}
      />

      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={busy} className="flex-1">
          {busy ? 'Enregistrement…' : 'Changer le mot de passe'}
        </Button>

        {/* Seule issue si l'opérateur ne connaît pas son mot de passe actuel :
            l'écran ne doit pas être une impasse. */}
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() => {
            void signOut();
          }}
        >
          Quitter
        </Button>
      </div>

      <p className="text-xs text-ink-faint">
        Une erreur sur le mot de passe actuel compte comme un échec de connexion.
      </p>
    </form>
  );
}

export default function ChangePasswordPage() {
  return (
    <Suspense fallback={<Spinner label="Chargement…" />}>
      <ChangePasswordForm />
    </Suspense>
  );
}
