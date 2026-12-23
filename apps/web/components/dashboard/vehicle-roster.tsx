'use client';

import type { FleetVehicle, VehicleStatus } from '@sentinel/shared';
import { useMemo, useState } from 'react';

import { cn } from '../../lib/cn';
import { formatHourMinute, formatSpeed } from '../../lib/format';
import { statusAt } from '../../lib/map/status';
import { listState } from '../../lib/ui/list-state';
import { Card, CardAction, CardHeader } from '../ui/card';
import { Icon } from '../ui/icon';
import { ListPlaceholder } from '../ui/list-placeholder';
import { SignalBars } from '../ui/signal-bars';

/** Combien de barres allumées, et de quelle couleur, pour chaque statut. */
const SIGNAL: Record<VehicleStatus, { bars: number; tone: 'ok' | 'warn' | 'alert' | 'idle' }> = {
  EN_LIGNE: { bars: 4, tone: 'ok' },
  RETARD: { bars: 2, tone: 'warn' },
  PERDU: { bars: 1, tone: 'alert' },
  PANNE: { bars: 0, tone: 'idle' },
};

const DOT: Record<VehicleStatus, string> = {
  EN_LIGNE: 'bg-ok',
  RETARD: 'bg-warn',
  PERDU: 'bg-alert',
  PANNE: 'bg-idle',
};

const STATUS_TEXT: Record<VehicleStatus, string> = {
  EN_LIGNE: 'liaison normale',
  RETARD: 'retard de transmission',
  PERDU: 'silencieux',
  PANNE: 'hors service',
};

/**
 * Répertoire des véhicules en service (design SITAC v2, § 5).
 *
 * Une recherche, des pastilles d'unité, et des lignes denses : indicatif,
 * unité, vitesse, qualité de liaison, heure de la dernière trame. La ligne
 * **désigne** — c'est le même véhicule que la carte entoure et que la fiche
 * décrit.
 *
 * Les pastilles filtrent sur le **type** de véhicule et non sur l'unité, comme
 * dans la maquette : le nom d'unité n'est pas dans l'instantané de flotte (il
 * demanderait une seconde requête et un droit que tout opérateur n'a pas),
 * tandis que le type y est et sépare ce qu'on cherche à séparer — un blindé
 * d'un camion logistique.
 */
export function VehicleRoster({
  vehicles,
  elapsedMs,
  selectedId,
  onSelect,
  pending,
  failed,
  onRetry,
}: {
  vehicles: readonly FleetVehicle[];
  elapsedMs: number;
  selectedId: string | null;
  onSelect: (vehicleId: string) => void;
  pending: boolean;
  failed: boolean;
  onRetry: () => void;
}) {
  const [query, setQuery] = useState('');
  const [type, setType] = useState<string>('TOUS');

  const types = useMemo(
    () => ['TOUS', ...new Set(vehicles.map((vehicle) => vehicle.type))],
    [vehicles],
  );

  const shown = useMemo(() => {
    const needle = query.trim().toUpperCase();

    return vehicles.filter(
      (vehicle) =>
        (type === 'TOUS' || vehicle.type === type) &&
        (needle === '' || vehicle.callSign.toUpperCase().includes(needle)),
    );
  }, [vehicles, query, type]);

  const state = listState({ pending, failed, count: shown.length });
  const filtered = query.trim() !== '' || type !== 'TOUS';

  return (
    <Card>
      <CardHeader
        title="VÉHICULES EN SERVICE"
        icon={<Icon name="fleet" size={16} className="text-khaki" strokeWidth={1.8} />}
        count={`(${shown.length}/${vehicles.length})`}
        action={
          <CardAction
            onClick={() => {
              setQuery('');
              setType('TOUS');
            }}
          >
            VOIR TOUT
          </CardAction>
        }
      />

      <div className="flex shrink-0 items-center gap-1.5 border-b border-line px-2.5 py-2">
        <input
          type="search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
          aria-label="Rechercher un indicatif"
          placeholder="Rechercher…"
          className="min-w-0 flex-1 rounded-[5px] border border-line bg-input px-2.5 py-1 font-mono text-[12px] text-ink outline-none placeholder:text-ink-faint focus:border-accent"
        />

        {types.map((value) => (
          <button
            key={value}
            type="button"
            onClick={() => {
              setType(value);
            }}
            aria-pressed={type === value}
            className={cn(
              'rounded border px-2 py-[3px] text-[12.5px] tracking-[1px]',
              type === value
                ? 'border-accent bg-accent-soft text-accent-hi'
                : 'border-line text-ink-muted hover:border-khaki hover:text-ink',
            )}
          >
            {value}
          </button>
        ))}
      </div>

      <ListPlaceholder
        state={state}
        loading="Chargement de la flotte…"
        failure="La flotte n’a pas pu être chargée."
        empty={filtered ? 'Aucun véhicule ne correspond.' : 'Aucun véhicule dans votre périmètre.'}
        onRetry={onRetry}
      />

      {state !== 'garni' ? null : (
        <ul className="min-h-0 flex-1 overflow-y-auto">
          {shown.map((vehicle) => {
            const status = statusAt(vehicle, elapsedMs);
            const signal = SIGNAL[status];
            const selected = vehicle.vehicleId === selectedId;

            return (
              <li key={vehicle.vehicleId}>
                <button
                  type="button"
                  onClick={() => {
                    onSelect(vehicle.vehicleId);
                  }}
                  aria-pressed={selected}
                  className={cn(
                    'grid w-full grid-cols-[9px_74px_1fr_auto_auto] items-center gap-2.5 border-b border-divider px-3 py-[7px] text-left',
                    selected
                      ? 'bg-accent-soft/40 shadow-[inset_3px_0_0_var(--color-accent)]'
                      : 'hover:bg-raise',
                  )}
                >
                  {/* La pastille double le nombre de barres : la couleur ne
                      porte jamais seule l'information (PRD.md §5). */}
                  <span aria-hidden="true" className={cn('size-[9px] rounded-full', DOT[status])} />
                  <span className="text-[15.5px] font-semibold tracking-[1px]">
                    {vehicle.callSign}
                  </span>
                  <span className="text-[12px] tracking-[1px] text-ink-muted">{vehicle.type}</span>
                  <span className="text-right font-mono text-[12.5px] text-ink-muted">
                    {formatSpeed(vehicle.lastPosition?.speedKmh ?? null)}
                  </span>
                  <span className="flex items-center gap-2">
                    <SignalBars
                      filled={signal.bars}
                      tone={signal.tone}
                      label={STATUS_TEXT[status]}
                    />
                    <span className="font-mono text-[12px] text-ink-faint">
                      {vehicle.lastPosition === null
                        ? '--:--'
                        : formatHourMinute(Date.parse(vehicle.lastPosition.deviceTime))}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
