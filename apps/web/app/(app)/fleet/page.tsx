'use client';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';

import { FleetPanel } from '../../../components/fleet/fleet-panel';
import { Card } from '../../../components/ui/card';
import { VehicleSheet } from '../../../components/fleet/vehicle-sheet';
import { useApiClient } from '../../../components/session-provider';
import { fetchFleetSnapshot, fleetKeys } from '../../../lib/api/fleet';
import { useFleetUi } from '../../../lib/fleet/store';
import { useElapsed } from '../../../lib/hooks/use-elapsed';

/**
 * Page flotte (TASKS.md 7.4).
 *
 * Le **même** panneau que dans la vue carte, à pleine hauteur : un opérateur
 * qui cherche un véhicule dans une longue liste n'a pas à sacrifier la carte
 * pour la parcourir. Le magasin d'interface étant partagé, la recherche, les
 * filtres et la sélection survivent au passage d'un écran à l'autre — et le
 * véhicule désigné ici est celui que la carte rejoindra en y revenant.
 *
 * La requête porte la même clé de cache que la vue carte : passer de l'une à
 * l'autre ne redemande rien au serveur.
 */
export default function FleetPage() {
  const client = useApiClient();

  const snapshot = useQuery({
    queryKey: fleetKeys.snapshot(),
    queryFn: ({ signal }) => fetchFleetSnapshot(client, signal),
  });

  const elapsed = useElapsed(snapshot.dataUpdatedAt);

  const selectedId = useFleetUi((state) => state.selectedId);
  const select = useFleetUi((state) => state.select);

  const selected =
    snapshot.data?.vehicles.find((vehicle) => vehicle.vehicleId === selectedId) ?? null;

  return (
    <div className="flex h-full min-h-0 justify-center gap-2.5">
      <div className="flex h-full min-h-0 w-full max-w-md flex-col gap-2">
        {/* Attente, échec et vide sont portés par le panneau lui-même
            (TASKS.md 7.14) : les dédoubler ici afficherait deux fois la même
            phrase sur le même écran. */}
        <Card className="min-h-0 flex-1">
          <FleetPanel
            vehicles={snapshot.data?.vehicles ?? []}
            elapsedMs={elapsed}
            pending={snapshot.isPending}
            failed={snapshot.isError}
            onRetry={() => {
              void snapshot.refetch();
            }}
          />
        </Card>

        {/* La liste désigne, la carte situe. Le lien dit où va la sélection
            plutôt que de laisser l'opérateur découvrir qu'elle l'a suivi. */}
        <p className="text-xs text-ink-faint">
          Le véhicule sélectionné est rejoint sur la{' '}
          <Link href="/map" className="text-accent underline underline-offset-2">
            carte
          </Link>
          .
        </p>
      </div>

      {selected === null ? null : (
        <Card className="hidden h-full min-h-0 w-72 shrink-0 lg:flex">
          <VehicleSheet
            vehicle={selected}
            elapsedMs={elapsed}
            onClose={() => {
              select(selected.vehicleId, 'liste');
            }}
          />
        </Card>
      )}
    </div>
  );
}
