'use client';

import { can } from '@sentinel/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { AuditTable } from '../../../components/admin/audit-table';
import { DeviceTable } from '../../../components/admin/device-table';
import { UserTable } from '../../../components/admin/user-table';
import { VehicleTable } from '../../../components/admin/vehicle-table';
import { useApiClient, useSession } from '../../../components/session-provider';
import { Alert } from '../../../components/ui/alert';
import { Card, CardHeader } from '../../../components/ui/card';
import { Icon } from '../../../components/ui/icon';
import { adminKeys, fetchUnits, fetchUsers, fetchVehicles } from '../../../lib/api/admin';
import { cn } from '../../../lib/cn';

type Tab = 'comptes' | 'vehicules' | 'terminaux' | 'audit';

const TAB_LABELS: Record<Tab, string> = {
  comptes: 'Comptes',
  vehicules: 'Véhicules',
  terminaux: 'Terminaux',
  audit: 'Journal d’audit',
};

/**
 * Administration (TASKS.md 7.13, PRD.md §2 F7).
 *
 * Quatre répertoires derrière quatre onglets. Trois d'entre eux écrivent, le
 * quatrième ne peut pas : le journal d'audit est en ajout seul, et l'écran le
 * dit plutôt que de laisser chercher un bouton qui n'existera jamais.
 *
 * **Les unités sont chargées ici, une fois, et descendues aux trois tables.**
 * Chacune en a besoin pour traduire un `unitId` en nom d'unité ; les charger
 * trois fois donnerait trois requêtes pour la même liste de trois lignes.
 * C'est aussi la première fois de l'interface que cette traduction est
 * possible — la route `/units` n'existait pas avant cette tâche, et l'écart
 * était consigné depuis la tâche 7.3.
 *
 * La navigation ne mène ici que les rôles qui ont `read user`, c'est-à-dire
 * l'administrateur seul (`lib/nav.ts`). La garde de session refuse la page aux
 * autres ; ce composant vérifie tout de même, parce qu'une URL se tape.
 */
export default function AdminPage() {
  const client = useApiClient();
  const user = useSession((state) => state.user);

  const [tab, setTab] = useState<Tab>('comptes');

  const mayAdminister = user !== null && can(user, 'read', 'user');

  const units = useQuery({
    queryKey: adminKeys.units(),
    queryFn: ({ signal }) => fetchUnits(client, signal),
    enabled: mayAdminister,
  });

  // Les véhicules servent à la table des terminaux — on affecte un terminal à un
  // véhicule — autant qu'à la leur.
  const vehicles = useQuery({
    queryKey: adminKeys.vehicles(),
    queryFn: ({ signal }) => fetchVehicles(client, signal),
    enabled: mayAdminister,
  });

  // Les comptes servent au journal : une ligne d'audit porte un identifiant
  // d'acteur, et un UUID ne se lit pas.
  const users = useQuery({
    queryKey: adminKeys.users(),
    queryFn: ({ signal }) => fetchUsers(client, signal),
    enabled: mayAdminister,
  });

  if (!mayAdminister) {
    return (
      <div className="p-6">
        <Alert tone="error">Votre rôle ne donne pas accès à l’administration.</Alert>
      </div>
    );
  }

  return (
    <Card className="h-full">
      <CardHeader
        title="ADMINISTRATION"
        icon={<Icon name="admin" size={16} className="text-khaki" strokeWidth={1.8} />}
      />

      <div className="flex shrink-0 items-center gap-1 border-b border-line px-3 py-1.5">
        {(['comptes', 'vehicules', 'terminaux', 'audit'] as const).map((value) => (
          <button
            key={value}
            type="button"
            onClick={() => {
              setTab(value);
            }}
            aria-pressed={tab === value}
            className={cn(
              'rounded px-2.5 py-1 text-[12.5px] tracking-[1px]',
              tab === value
                ? 'border border-accent bg-accent-soft text-accent-hi'
                : 'border border-transparent text-ink-muted hover:bg-raise hover:text-ink',
            )}
          >
            {TAB_LABELS[value]}
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {/* Trois requêtes de contexte, trois dégradations possibles. Aucune
            n'empêche la table de s'afficher, et c'est justement pourquoi il
            faut les dire : sans phrase, la panne se lit comme une donnée
            manquante — un UUID à la place d'un nom, une liste d'affectation
            vide — et on la prend pour la réalité (TASKS.md 7.14). Chacune
            n'apparaît que sur l'onglet qu'elle handicape. */}
        {units.isError ? (
          <div className="p-3 pb-0">
            <Alert tone="error">
              L’organigramme n’a pas pu être chargé : les unités s’afficheront sous forme
              d’identifiants.
            </Alert>
          </div>
        ) : null}

        {tab === 'terminaux' && vehicles.isError ? (
          <div className="p-3 pb-0">
            <Alert tone="error">
              La liste des véhicules n’a pas pu être chargée : l’affectation d’un terminal restera
              sans choix possible.
            </Alert>
          </div>
        ) : null}

        {tab === 'audit' && users.isError ? (
          <div className="p-3 pb-0">
            <Alert tone="error">
              Le répertoire des comptes n’a pas pu être chargé : les auteurs s’afficheront sous
              forme d’identifiants.
            </Alert>
          </div>
        ) : null}

        {tab === 'comptes' ? <UserTable units={units.data ?? []} /> : null}
        {tab === 'vehicules' ? <VehicleTable units={units.data ?? []} /> : null}
        {tab === 'terminaux' ? <DeviceTable vehicles={vehicles.data ?? []} /> : null}
        {tab === 'audit' ? <AuditTable users={users.data ?? []} /> : null}
      </div>
    </Card>
  );
}
