'use client';

import type { AdminVehicleView, IssuedDeviceKey } from '@sentinel/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import {
  adminKeys,
  assignDevice,
  createDevice,
  fetchDevices,
  revokeDevice,
  rotateDeviceKey,
} from '../../lib/api/admin';
import { adminWriteFailure } from '../../lib/admin/errors';
import { cn } from '../../lib/cn';
import { formatAge, formatBattery } from '../../lib/format';
import { listState } from '../../lib/ui/list-state';
import { ListPlaceholder } from '../ui/list-placeholder';
import { useApiClient } from '../session-provider';
import { Alert } from '../ui/alert';
import { Button } from '../ui/button';
import { TextField } from '../ui/text-field';
import { SecretNotice } from './secret-notice';

const FIELD =
  'h-8 rounded border border-line bg-elevated px-2 text-xs text-ink disabled:opacity-60';

/**
 * Terminaux : clés, affectations, révocation (PRD.md §2 F7, TASKS.md 7.13).
 *
 * Trois gestes, trois conséquences que l'écran énonce plutôt que de les laisser
 * deviner :
 *
 * - **renouveler la clé** invalide l'ancienne immédiatement — un terminal qui
 *   émet encore avec elle cesse d'être accepté ; c'est aussi ce qui **relève une
 *   révocation**, donc le geste par lequel on remet en service un matériel
 *   retrouvé ;
 * - **révoquer** coupe l'émission sans défaire l'affectation : le terminal reste
 *   rattaché à son véhicule, et l'historique ne porte pas de trou ;
 * - **réaffecter** décide à quel véhicule les positions suivantes seront
 *   attribuées. C'est pour cela que l'acte est journalisé.
 */
export function DeviceTable({ vehicles }: { vehicles: readonly AdminVehicleView[] }) {
  const client = useApiClient();
  const queryClient = useQueryClient();

  const [issued, setIssued] = useState<IssuedDeviceKey | null>(null);
  const [creating, setCreating] = useState(false);
  const [serial, setSerial] = useState('');
  const [model, setModel] = useState('');

  const devices = useQuery({
    queryKey: adminKeys.devices(),
    queryFn: ({ signal }) => fetchDevices(client, signal),
  });

  const invalidate = (): void => {
    void queryClient.invalidateQueries({ queryKey: adminKeys.devices() });
    // L'affectation se lit des deux côtés : la colonne « terminal » de la table
    // des véhicules vient de la même écriture.
    void queryClient.invalidateQueries({ queryKey: adminKeys.vehicles() });
  };

  const create = useMutation({
    mutationFn: () =>
      createDevice(client, {
        serial: serial.trim(),
        ...(model.trim() === '' ? {} : { model: model.trim() }),
      }),
    onSuccess(key) {
      setIssued(key);
      setCreating(false);
      setSerial('');
      setModel('');
      invalidate();
    },
  });

  const rotate = useMutation({
    mutationFn: (id: string) => rotateDeviceKey(client, id),
    onSuccess(key) {
      setIssued(key);
      invalidate();
    },
  });

  const revoke = useMutation({
    mutationFn: (id: string) => revokeDevice(client, id),
    onSuccess: invalidate,
  });

  const assign = useMutation({
    mutationFn: ({ id, vehicleId }: { id: string; vehicleId: string | null }) =>
      assignDevice(client, id, vehicleId),
    onSuccess: invalidate,
  });

  const busy = create.isPending || rotate.isPending || revoke.isPending || assign.isPending;
  const failure = create.error ?? rotate.error ?? revoke.error ?? assign.error;
  const now = Date.now();

  return (
    <div className="space-y-3 p-3">
      {issued === null ? null : (
        <SecretNotice
          title={`Clé du terminal « ${issued.device.serial} »`}
          secret={issued.key}
          hint="Recopiez-la dans le terminal ; elle remplace immédiatement la précédente."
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
              label="Numéro de série"
              value={serial}
              hint="Celui inscrit sur le matériel."
              onChange={(event) => {
                setSerial(event.target.value);
              }}
            />
            <TextField
              label="Modèle (facultatif)"
              value={model}
              onChange={(event) => {
                setModel(event.target.value);
              }}
            />
          </div>

          <p className="text-[11px] text-ink-faint">
            Une clé sera engendrée et affichée une seule fois.
          </p>

          <div className="flex gap-1.5">
            <Button
              type="submit"
              size="sm"
              variant="primary"
              disabled={busy || serial.trim() === ''}
            >
              {create.isPending ? 'Création…' : 'Créer le terminal'}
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
          Nouveau terminal
        </Button>
      )}

      <ListPlaceholder
        state={listState({
          pending: devices.isPending,
          failed: devices.isError,
          count: devices.data?.length ?? 0,
        })}
        loading="Chargement des terminaux…"
        failure="Les terminaux n’ont pas pu être chargés."
        empty="Aucun terminal enregistré."
        onRetry={() => {
          void devices.refetch();
        }}
      />

      {devices.data === undefined || devices.data.length === 0 ? null : (
        <table className="w-full text-left text-xs">
          <thead className="text-[11px] uppercase tracking-wide text-ink-faint">
            <tr>
              <th scope="col" className="py-1 font-medium">
                Série
              </th>
              <th scope="col" className="py-1 font-medium">
                Clé
              </th>
              <th scope="col" className="py-1 font-medium">
                Véhicule
              </th>
              <th scope="col" className="py-1 font-medium">
                Dernière trame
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
            {devices.data.map((device) => (
              <tr key={device.id} className="border-t border-line">
                <td className="py-1.5 font-mono text-ink">{device.serial}</td>

                <td className="py-1.5 font-mono text-[11px] text-ink-faint">
                  {/* Le préfixe, pas la clé : il identifie sans permettre de
                      s'en servir, et c'est ce qui figure dans le journal. */}
                  {device.keyPrefix}…
                </td>

                <td className="py-1.5">
                  <select
                    value={device.assignment?.vehicleId ?? ''}
                    disabled={busy}
                    aria-label={`Véhicule affecté au terminal ${device.serial}`}
                    onChange={(event) => {
                      assign.mutate({
                        id: device.id,
                        vehicleId: event.target.value === '' ? null : event.target.value,
                      });
                    }}
                    className={cn(FIELD, 'min-w-32')}
                  >
                    <option value="">— aucun —</option>
                    {vehicles.map((vehicle) => (
                      <option key={vehicle.id} value={vehicle.id}>
                        {vehicle.callSign}
                      </option>
                    ))}
                  </select>
                </td>

                <td className="py-1.5 tabular-nums text-ink-muted">
                  {/* Aucune donnée sans son âge (PRD.md §5). « jamais » plutôt
                      qu'un tiret : un terminal qui n'a jamais émis est une
                      information, pas un trou. */}
                  {device.lastSeenAt === null
                    ? 'jamais'
                    : `il y a ${formatAge(Math.max(0, now - Date.parse(device.lastSeenAt)))}`}
                  {device.batteryPct === null ? null : (
                    <span className="text-ink-faint"> · {formatBattery(device.batteryPct)}</span>
                  )}
                </td>

                <td className={cn('py-1.5', device.isRevoked ? 'text-alert' : 'text-ink-muted')}>
                  {device.isRevoked ? 'révoqué' : 'actif'}
                </td>

                <td className="py-1.5">
                  <div className="flex justify-end gap-1.5">
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy}
                      onClick={() => {
                        rotate.mutate(device.id);
                      }}
                    >
                      {device.isRevoked ? 'Nouvelle clé et remise en service' : 'Renouveler la clé'}
                    </Button>

                    {device.isRevoked ? null : (
                      <Button
                        size="sm"
                        variant="danger"
                        disabled={busy}
                        onClick={() => {
                          revoke.mutate(device.id);
                        }}
                      >
                        Révoquer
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
