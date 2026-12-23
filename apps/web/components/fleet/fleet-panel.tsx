'use client';

import type { FleetVehicle } from '@sentinel/shared';
import { useEffect, useMemo, useRef } from 'react';

import { applyFilters, countByStatus, isFiltered, sortForDisplay } from '../../lib/fleet/filters';
import { useFleetUi } from '../../lib/fleet/store';
import { listState } from '../../lib/ui/list-state';
import { ListPlaceholder } from '../ui/list-placeholder';
import { FleetFilters } from './fleet-filters';
import { VehicleRow } from './vehicle-row';

/** Identifiant DOM d'une ligne, pour la ramener à l'écran depuis la carte. */
const rowId = (vehicleId: string): string => `flotte-${vehicleId}`;

/**
 * Panneau flotte (TASKS.md 7.4).
 *
 * Liste, recherche, filtres, et la moitié « liste » de la sélection
 * synchronisée : cliquer une ligne désigne le véhicule, cliquer un marqueur
 * ramène sa ligne à l'écran. Les deux passent par le même magasin, ce qui
 * évite la boucle de rappels qu'un état porté par chaque page aurait produite.
 *
 * Le panneau montre **tous** les véhicules, y compris ceux qu'aucune trame n'a
 * jamais atteints. C'est ici qu'ils deviennent visibles : la carte ne peut pas
 * les placer faute de coordonnées, et sans cette liste ils n'existeraient nulle
 * part dans l'interface.
 */
export function FleetPanel({
  vehicles,
  elapsedMs,
  pending = false,
  failed = false,
  onRetry,
}: {
  vehicles: readonly FleetVehicle[];
  elapsedMs: number;
  /** Une réponse est attendue : le panneau ne dit pas « aucun véhicule ». */
  pending?: boolean;
  failed?: boolean;
  onRetry?: () => void;
}) {
  const filters = useFleetUi((state) => state.filters);
  const selectedId = useFleetUi((state) => state.selectedId);
  const origin = useFleetUi((state) => state.origin);
  const select = useFleetUi((state) => state.select);

  const list = useRef<HTMLUListElement>(null);

  const counts = useMemo(() => countByStatus(vehicles, elapsedMs), [vehicles, elapsedMs]);

  const shown = useMemo(
    () => sortForDisplay(applyFilters(vehicles, filters, elapsedMs)),
    [vehicles, filters, elapsedMs],
  );

  useEffect(() => {
    // Seulement quand la sélection vient de la carte : venant de la liste, la
    // ligne est déjà sous les yeux — et la faire défiler déplacerait ce que
    // l'opérateur vient de cliquer.
    if (selectedId === null || origin !== 'carte') return;

    const row = list.current?.querySelector(`#${CSS.escape(rowId(selectedId))}`);
    row?.scrollIntoView({ block: 'nearest' });
  }, [selectedId, origin]);

  /*
   * L'ordre des états est décidé par `listState`, pas ici (TASKS.md 7.14).
   *
   * Avant lui, ce panneau affichait « aucun véhicule dans votre périmètre »
   * pendant la seconde où l'instantané arrivait — un message faux, affirmatif,
   * et lu, puisqu'il apparaissait à l'ouverture de l'écran.
   */
  const state = listState({ pending, failed, count: shown.length });

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <div className="flex items-baseline justify-between gap-2 border-b border-line px-2 py-1.5">
        <h2 className="text-xs font-medium uppercase tracking-wide text-ink-faint">Flotte</h2>
        <span className="font-mono text-[11px] tabular-nums text-ink-faint">
          {shown.length === vehicles.length
            ? `${vehicles.length}`
            : `${shown.length} / ${vehicles.length}`}
        </span>
      </div>

      <FleetFilters counts={counts} />

      {/* Deux vides, deux causes, deux phrases : « rien ne correspond » se
          corrige en relâchant un filtre, « aucun véhicule » non. */}
      <ListPlaceholder
        state={state}
        loading="Chargement de la flotte…"
        failure="La flotte n’a pas pu être chargée."
        empty={
          isFiltered(filters)
            ? 'Aucun véhicule ne correspond aux filtres.'
            : 'Aucun véhicule dans votre périmètre.'
        }
        {...(onRetry === undefined ? {} : { onRetry })}
      />

      {state !== 'garni' ? null : (
        <ul ref={list} className="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-1.5">
          {shown.map((vehicle) => (
            <li key={vehicle.vehicleId} id={rowId(vehicle.vehicleId)}>
              <VehicleRow
                vehicle={vehicle}
                elapsedMs={elapsedMs}
                selected={vehicle.vehicleId === selectedId}
                onSelect={() => {
                  select(vehicle.vehicleId, 'liste');
                }}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
