'use client';

import { MANAGEABLE_ROLES } from '@sentinel/shared';
import type { AdminUserView, IssuedCredentials, Role, UnitView } from '@sentinel/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { adminKeys, createUser, fetchUsers, resetPassword, updateUser } from '../../lib/api/admin';
import { adminWriteFailure } from '../../lib/admin/errors';
import { cn } from '../../lib/cn';
import { ROLE_LABELS } from '../../lib/labels';
import { listState } from '../../lib/ui/list-state';
import { ListPlaceholder } from '../ui/list-placeholder';
import { useApiClient, useSession } from '../session-provider';
import { Alert } from '../ui/alert';
import { Button } from '../ui/button';
import { TextField } from '../ui/text-field';
import { SecretNotice } from './secret-notice';

const FIELD =
  'h-8 rounded border border-line bg-elevated px-2 text-xs text-ink disabled:opacity-60';

/**
 * Comptes (PRD.md §2 F7, TASKS.md 7.13).
 *
 * **Aucune suppression**, et ce n'est pas un oubli : un compte est référencé
 * par les zones qu'il a créées, les messages qu'il a envoyés, les annotations
 * qu'il a posées et — surtout — par chaque ligne du journal d'audit qui porte
 * son nom. La base refuserait d'ailleurs l'effacement (`onDelete: Restrict`).
 * Le vocabulaire d'audit lui-même dit `USER_DISABLE`, pas « delete » : fermer un
 * accès est l'opération réelle, et elle est réversible.
 */
export function UserTable({ units }: { units: readonly UnitView[] }) {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const me = useSession((state) => state.user);

  const [issued, setIssued] = useState<IssuedCredentials | null>(null);
  const [creating, setCreating] = useState(false);
  const [username, setUsername] = useState('');
  const [fullName, setFullName] = useState('');
  const [role, setRole] = useState<Role>('OPERATEUR');
  const [unitId, setUnitId] = useState('');

  const users = useQuery({
    queryKey: adminKeys.users(),
    queryFn: ({ signal }) => fetchUsers(client, signal),
  });

  const invalidate = (): void => {
    void queryClient.invalidateQueries({ queryKey: adminKeys.users() });
  };

  const create = useMutation({
    mutationFn: () =>
      createUser(client, { username: username.trim(), fullName: fullName.trim(), role, unitId }),
    onSuccess(credentials) {
      setIssued(credentials);
      setCreating(false);
      setUsername('');
      setFullName('');
      invalidate();
    },
  });

  const patch = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      updateUser(client, id, { isActive }),
    onSuccess: invalidate,
  });

  const reset = useMutation({
    mutationFn: (id: string) => resetPassword(client, id),
    onSuccess(credentials) {
      setIssued(credentials);
      invalidate();
    },
  });

  const unitName = (id: string): string =>
    units.find((unit) => unit.id === id)?.name ?? 'unité inconnue';

  const busy = create.isPending || patch.isPending || reset.isPending;
  const failure = create.error ?? patch.error ?? reset.error;

  return (
    <div className="space-y-3 p-3">
      {issued === null ? null : (
        <SecretNotice
          title={`Mot de passe provisoire de « ${issued.user.username} »`}
          secret={issued.temporaryPassword}
          hint="Remettez-le à son destinataire ; son changement lui sera imposé à la première connexion."
          onDismiss={() => {
            setIssued(null);
          }}
        />
      )}

      {failure === null ? null : <Alert tone="error">{adminWriteFailure(failure)}</Alert>}

      {creating ? (
        <form
          className="space-y-2 rounded border border-line p-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy) create.mutate();
          }}
        >
          <div className="grid gap-2 sm:grid-cols-2">
            <TextField
              label="Identifiant de connexion"
              value={username}
              hint="Minuscules, chiffres, « . », « - » et « _ »."
              onChange={(event) => {
                setUsername(event.target.value);
              }}
            />
            <TextField
              label="Nom complet"
              value={fullName}
              onChange={(event) => {
                setFullName(event.target.value);
              }}
            />

            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-ink-muted">Rôle</span>
              <select
                value={role}
                onChange={(event) => {
                  setRole(event.target.value as Role);
                }}
                className={FIELD}
              >
                {MANAGEABLE_ROLES.map((value) => (
                  <option key={value} value={value}>
                    {ROLE_LABELS[value]}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-ink-muted">Unité</span>
              <select
                value={unitId}
                onChange={(event) => {
                  setUnitId(event.target.value);
                }}
                className={FIELD}
              >
                <option value="">— choisir —</option>
                {units.map((unit) => (
                  <option key={unit.id} value={unit.id}>
                    {unit.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <p className="text-[11px] text-ink-faint">
            {/* Dit avant, pas découvert après : l'administrateur doit savoir
                qu'il aura un secret à transmettre. */}
            Un mot de passe provisoire sera engendré et affiché une seule fois.
          </p>

          <div className="flex gap-1.5">
            <Button
              type="submit"
              size="sm"
              variant="primary"
              disabled={busy || username.trim() === '' || fullName.trim() === '' || unitId === ''}
            >
              {create.isPending ? 'Création…' : 'Créer le compte'}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setCreating(false);
              }}
            >
              Annuler
            </Button>
          </div>
        </form>
      ) : (
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            setCreating(true);
          }}
        >
          Nouveau compte
        </Button>
      )}

      <ListPlaceholder
        state={listState({
          pending: users.isPending,
          failed: users.isError,
          count: users.data?.length ?? 0,
        })}
        loading="Chargement des comptes…"
        failure="Les comptes n’ont pas pu être chargés."
        // Un répertoire de comptes vide n'arrive qu'avant le premier seed : le
        // dire vaut mieux qu'un tableau d'en-têtes seuls, qu'on prend pour une
        // panne.
        empty="Aucun compte enregistré."
        onRetry={() => {
          void users.refetch();
        }}
      />

      {users.data === undefined || users.data.length === 0 ? null : (
        <table className="w-full text-left text-xs">
          <thead className="text-[11px] uppercase tracking-wide text-ink-faint">
            <tr>
              <th scope="col" className="py-1 font-medium">
                Identifiant
              </th>
              <th scope="col" className="py-1 font-medium">
                Nom
              </th>
              <th scope="col" className="py-1 font-medium">
                Rôle
              </th>
              <th scope="col" className="py-1 font-medium">
                Unité
              </th>
              <th scope="col" className="py-1 font-medium">
                État
              </th>
              <th scope="col" className="py-1">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>

          <tbody>
            {users.data.map((user) => (
              <tr key={user.id} className="border-t border-line align-top">
                <td className="py-1.5 font-mono text-ink">{user.username}</td>
                <td className="py-1.5 text-ink-muted">{user.fullName}</td>
                <td className="py-1.5 text-ink-muted">{ROLE_LABELS[user.role]}</td>
                <td className="py-1.5 text-ink-muted">{unitName(user.unitId)}</td>
                <td className={cn('py-1.5', user.isActive ? 'text-ink-muted' : 'text-warn')}>
                  <UserState user={user} />
                </td>
                <td className="py-1.5">
                  <div className="flex justify-end gap-1.5">
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => {
                        reset.mutate(user.id);
                      }}
                    >
                      Réinitialiser
                    </Button>

                    {/* Un administrateur ne se ferme pas la porte : le serveur le
                        refuse, l'interface ne le propose pas. */}
                    {user.id === me?.id ? null : (
                      <Button
                        size="sm"
                        variant={user.isActive ? 'danger' : 'secondary'}
                        disabled={busy}
                        onClick={() => {
                          patch.mutate({ id: user.id, isActive: !user.isActive });
                        }}
                      >
                        {user.isActive ? 'Désactiver' : 'Réactiver'}
                      </Button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/**
 * L'état d'un compte en un mot.
 *
 * Trois états et non deux : « verrouillé » n'est pas « désactivé ». Le premier
 * se lève tout seul au bout de quinze minutes — ou par une réinitialisation —,
 * le second est une décision. Les confondre ferait désactiver un compte qui
 * n'avait besoin que d'attendre.
 */
function UserState({ user }: { user: AdminUserView }) {
  if (!user.isActive) return <>désactivé</>;

  const locked = user.lockedUntil !== null && Date.parse(user.lockedUntil) > Date.now();
  if (locked) return <>verrouillé</>;

  return <>{user.mustChangePassword ? 'mot de passe à changer' : 'actif'}</>;
}
