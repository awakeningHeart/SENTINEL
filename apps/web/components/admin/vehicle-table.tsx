'use client';

import { VEHICLE_TYPES } from '@sentinel/shared';
import type { UnitView, VehicleType } from '@sentinel/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { adminKeys, createVehicle, fetchVehicles, updateVehicle } from '../../lib/api/admin';
import { adminWriteFailure } from '../../lib/admin/errors';
import { cn } from '../../lib/cn';
import { VEHICLE_TYPE_LABELS } from '../../lib/labels';
import { listState } from '../../lib/ui/list-state';
import { ListPlaceholder } from '../ui/list-placeholder';
import { useApiClient } from '../session-provider';
import { Alert } from '../ui/alert';
import { Button } from '../ui/button';
import { TextField } from '../ui/text-field';

const FIELD =
  'h-8 rounded border border-line bg-elevated px-2 text-xs text-ink disabled:opacity-60';

/** Seuil proposé par défaut. Celui de la base ; l'administrateur le corrige. */
const DEFAULT_MAX_SPEED = 90;

/**
 * Véhicules (PRD.md §2 F7, TASKS.md 7.13).
 *
 * **Aucune suppression non plus** : un véhicule est référencé par ses positions,
 * ses alertes, ses messages et ses affectations de terminal. Le retirer du
 * service (`isActive`) est l'opération réelle — c'est d'ailleurs celle que la
 * carte lit déjà pour afficher un marqueur gris « hors service ».
 *
 * Le **seuil de vitesse** est éditable ici parce que c'est un paramètre de
 * règle : il alimente `EXCES_VITESSE` (PRD.md §2 F5). Le ranger dans une fiche
 * sans le dire en ferait une décoration, et personne ne comprendrait pourquoi
 * une alerte se déclenche à 95 km/h.
 */
export function VehicleTable({ units }: { units: readonly UnitView[] }) {
  const client = useApiClient();
  const queryClient = useQueryClient();

  const [creating, setCreating] = useState(false);
  const [callSign, setCallSign] = useState('');
  const [type, setType] = useState<VehicleType>('LEGER');
  const [unitId, setUnitId] = useState('');
  const [maxSpeedKmh, setMaxSpeedKmh] = useState(String(DEFAULT_MAX_SPEED));

  const vehicles = useQuery({
    queryKey: adminKeys.vehicles(),
    queryFn: ({ signal }) => fetchVehicles(client, signal),
  });

  const invalidate = (): void => {
    void queryClient.invalidateQueries({ queryKey: adminKeys.vehicles() });
  };

  const create = useMutation({
    mutationFn: () =>
      createVehicle(client, {
        callSign: callSign.trim().toUpperCase(),
        type,
        unitId,
        maxSpeedKmh: Number(maxSpeedKmh),
      }),
    onSuccess() {
      setCreating(false);
      setCallSign('');
      invalidate();
    },
  });

  const patch = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      updateVehicle(client, id, { isActive }),
    onSuccess: invalidate,
  });

  const speed = useMutation({
    mutationFn: ({ id, value }: { id: string; value: number }) =>
      updateVehicle(client, id, { maxSpeedKmh: value }),
    onSuccess: invalidate,
  });

  const unitName = (id: string): string =>
    units.find((unit) => unit.id === id)?.name ?? 'unité inconnue';

  const busy = create.isPending || patch.isPending || speed.isPending;
  const failure = create.error ?? patch.error ?? speed.error;

  return (
    <div className="space-y-3 p-3">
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
              label="Indicatif"
              value={callSign}
              hint="Majuscules, chiffres et tirets — NIA-07."
              onChange={(event) => {
                setCallSign(event.target.value);
              }}
            />

            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-ink-muted">Type</span>
              <select
                value={type}
                onChange={(event) => {
                  setType(event.target.value as VehicleType);
                }}
                className={FIELD}
              >
                {VEHICLE_TYPES.map((value) => (
                  <option key={value} value={value}>
                    {VEHICLE_TYPE_LABELS[value]}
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

            <TextField
              label="Seuil de vitesse (km/h)"
              type="number"
              min={30}
              max={200}
              value={maxSpeedKmh}
              hint="Au-dessus, la règle « excès de vitesse » se déclenche."
              onChange={(event) => {
                setMaxSpeedKmh(event.target.value);
              }}
            />
          </div>

          <div className="flex gap-1.5">
            <Button
              type="submit"
              size="sm"
              variant="primary"
              disabled={busy || callSign.trim() === '' || unitId === ''}
            >
              {create.isPending ? 'Création…' : 'Créer le véhicule'}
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
          Nouveau véhicule
        </Button>
      )}

      <ListPlaceholder
        state={listState({
          pending: vehicles.isPending,
          failed: vehicles.isError,
          count: vehicles.data?.length ?? 0,
        })}
        loading="Chargement des véhicules…"
        failure="Les véhicules n’ont pas pu être chargés."
        empty="Aucun véhicule enregistré."
        onRetry={() => {
          void vehicles.refetch();
        }}
      />

      {vehicles.data === undefined || vehicles.data.length === 0 ? null : (
        <table className="w-full text-left text-xs">
          <thead className="text-[11px] uppercase tracking-wide text-ink-faint">
            <tr>
              <th scope="col" className="py-1 font-medium">
                Indicatif
              </th>
              <th scope="col" className="py-1 font-medium">
                Type
              </th>
              <th scope="col" className="py-1 font-medium">
                Unité
              </th>
              <th scope="col" className="py-1 font-medium">
                Seuil
              </th>
              <th scope="col" className="py-1 font-medium">
                Terminal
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
            {vehicles.data.map((vehicle) => (
              <tr key={vehicle.id} className="border-t border-line">
                <td className="py-1.5 font-mono text-ink">{vehicle.callSign}</td>
                <td className="py-1.5 text-ink-muted">{VEHICLE_TYPE_LABELS[vehicle.type]}</td>
                <td className="py-1.5 text-ink-muted">{unitName(vehicle.unitId)}</td>
                <td className="py-1.5">
                  <input
                    type="number"
                    min={30}
                    max={200}
                    defaultValue={vehicle.maxSpeedKmh}
                    disabled={busy}
                    aria-label={`Seuil de vitesse de ${vehicle.callSign}`}
                    // Enregistré à la sortie du champ : une frappe par requête
                    // écrirait cinq fois pour passer de 90 à 120.
                    onBlur={(event) => {
                      const value = Number(event.target.value);
                      if (value !== vehicle.maxSpeedKmh && Number.isFinite(value)) {
                        speed.mutate({ id: vehicle.id, value });
                      }
                    }}
                    className={cn(FIELD, 'w-20 tabular-nums')}
                  />
                </td>
                <td className="py-1.5 font-mono text-[11px] text-ink-muted">
                  {/* Un véhicule sans terminal n'émet rien : c'est la première
                      chose à vérifier devant un marqueur qui ne bouge pas. */}
                  {vehicle.deviceSerial ?? <span className="text-warn">aucun</span>}
                </td>
                <td className={cn('py-1.5', vehicle.isActive ? 'text-ink-muted' : 'text-warn')}>
                  {vehicle.isActive ? 'en service' : 'hors service'}
                </td>
                <td className="py-1.5 text-right">
                  <Button
                    size="sm"
                    variant={vehicle.isActive ? 'danger' : 'secondary'}
                    disabled={busy}
                    onClick={() => {
                      patch.mutate({ id: vehicle.id, isActive: !vehicle.isActive });
                    }}
                  >
                    {vehicle.isActive ? 'Retirer du service' : 'Remettre en service'}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
