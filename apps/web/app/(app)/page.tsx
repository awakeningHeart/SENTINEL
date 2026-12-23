'use client';

import { can } from '@sentinel/shared';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { AlertFeed } from '../../components/dashboard/alert-feed';
import { LinkStatusPanel } from '../../components/dashboard/link-status';
import { MapLegend } from '../../components/dashboard/map-legend';
import { SituationOverview } from '../../components/dashboard/situation-overview';
import { TacticalMessaging } from '../../components/dashboard/tactical-messaging';
import { VehicleCard } from '../../components/dashboard/vehicle-card';
import { VehicleRoster } from '../../components/dashboard/vehicle-roster';
import { FleetMap } from '../../components/map/fleet-map';
import { useApiClient, useSession } from '../../components/session-provider';
import { Card, CardHeader } from '../../components/ui/card';
import { Icon } from '../../components/ui/icon';
import { ACTIVE_ONLY } from '../../lib/alerts/filters';
import { alertKeys, fetchAlerts } from '../../lib/api/alerts';
import { fetchFleetSnapshot, fleetKeys } from '../../lib/api/fleet';
import { fetchGeofences, geofenceKeys } from '../../lib/api/geofences';
import { overviewOf } from '../../lib/fleet/overview';
import { useFleetUi } from '../../lib/fleet/store';
import { useElapsed } from '../../lib/hooks/use-elapsed';
import { NO_ANNOTATIONS } from '../../lib/map/annotations';
import { fleetToFeatures } from '../../lib/map/geojson';
import { landingPathFor } from '../../lib/nav';
import { zonesToFeatures } from '../../lib/map/zones';

/**
 * Tableau de bord (design « Dashboard SITAC v2 »).
 *
 * L'écran d'un opérateur de veille : **tout sur une page, sans défilement**. Il
 * doit comprendre la situation de la flotte d'un coup d'œil et agir — prendre
 * en compte une alerte, contacter un équipage — sans quitter la vue. C'est ce
 * qui justifie la densité : chaque saut vers un autre écran est une seconde où
 * l'opérateur ne regarde plus la carte.
 *
 * **Une seule sélection traverse tout l'écran.** Le véhicule désigné dans la
 * liste est celui que la carte entoure, celui que la fiche décrit, et celui à
 * qui la messagerie s'adresse. Elle vit dans le magasin partagé de la flotte :
 * la carte plein écran et l'écran flotte la retrouvent telle quelle.
 *
 * Les requêtes partagent les **entrées de cache** des autres écrans — instantané
 * de flotte, alertes actives, zones. Passer du tableau de bord à la carte ne
 * redemande rien au serveur, et les deux écrans ne peuvent pas afficher deux
 * comptes différents.
 */
export default function DashboardPage() {
  const client = useApiClient();
  const router = useRouter();
  const user = useSession((state) => state.user);

  const selectedId = useFleetUi((state) => state.selectedId);
  const origin = useFleetUi((state) => state.origin);
  const select = useFleetUi((state) => state.select);

  /** Incrémenté par « CONTACTER » : la messagerie met alors le focus sur sa saisie. */
  const [contactNonce, setContactNonce] = useState(0);

  const mayReadPositions = user !== null && can(user, 'read', 'position');
  const mayReadAlerts = user !== null && can(user, 'read', 'alert');
  const mayReadZones = user !== null && can(user, 'read', 'geofence');
  const mayReadMessages = user !== null && can(user, 'read', 'message');

  useEffect(() => {
    // L'`ANALYSTE` n'a pas le temps réel (PRD.md §1) : ce tableau de bord lui
    // serait vide de bout en bout. Il part vers sa première destination —
    // l'historique — plutôt que de rester devant six panneaux en erreur.
    if (user !== null && !mayReadPositions) router.replace(landingPathFor(user));
  }, [user, mayReadPositions, router]);

  const snapshot = useQuery({
    queryKey: fleetKeys.snapshot(),
    queryFn: ({ signal }) => fetchFleetSnapshot(client, signal),
    enabled: mayReadPositions,
  });

  const alerts = useQuery({
    queryKey: alertKeys.list(ACTIVE_ONLY),
    queryFn: ({ signal }) => fetchAlerts(client, ACTIVE_ONLY, signal),
    enabled: mayReadAlerts,
  });

  const zones = useQuery({
    queryKey: geofenceKeys.list(),
    queryFn: ({ signal }) => fetchGeofences(client, signal),
    enabled: mayReadZones,
  });

  const elapsed = useElapsed(snapshot.dataUpdatedAt);

  const vehicles = useMemo(() => snapshot.data?.vehicles ?? [], [snapshot.data]);
  const overview = useMemo(() => overviewOf(vehicles, elapsed), [vehicles, elapsed]);

  const collection = useMemo(
    () => (snapshot.data === undefined ? null : fleetToFeatures(snapshot.data, elapsed)),
    [snapshot.data, elapsed],
  );

  const zoneCollection = useMemo(() => zonesToFeatures(zones.data ?? []), [zones.data]);

  const selected = vehicles.find((vehicle) => vehicle.vehicleId === selectedId) ?? null;

  const pickFromList = useCallback(
    (vehicleId: string) => {
      select(vehicleId, 'liste');
    },
    [select],
  );

  const pickFromMap = useCallback(
    (vehicleId: string) => {
      select(vehicleId, 'carte');
    },
    [select],
  );

  return (
    <div className="grid h-full min-h-0 grid-cols-[1fr_316px] gap-2.5">
      <div className="grid min-h-0 min-w-0 grid-rows-[1fr_236px] gap-2.5">
        <Card>
          <CardHeader
            title="CARTE OPÉRATIONNELLE"
            icon={<Icon name="map" size={16} className="text-khaki" strokeWidth={1.8} />}
          />

          <div className="relative min-h-0 flex-1">
            {collection === null ? null : (
              <FleetMap
                collection={collection}
                selectedId={selectedId}
                // Ne suit que les désignations venues de la liste : cliquer un
                // marqueur ne doit pas déplacer la carte sous le doigt.
                focusId={origin === 'liste' ? selectedId : null}
                onSelect={pickFromMap}
                zones={{
                  collection: zoneCollection,
                  selectedId: null,
                  focusBounds: null,
                  onSelect: () => undefined,
                }}
                annotations={{
                  // Les annotations vivent sur la carte plein écran : ce
                  // tableau de bord montre la situation, il ne la commente pas.
                  collection: NO_ANNOTATIONS,
                  selectedId: null,
                  onSelect: () => undefined,
                }}
                sketch={null}
              />
            )}

            <MapLegend />

            {selected === null ? null : (
              <VehicleCard
                vehicle={selected}
                elapsedMs={elapsed}
                onClose={() => {
                  select(selected.vehicleId, 'liste');
                }}
                onContact={() => {
                  setContactNonce((value) => value + 1);
                }}
              />
            )}
          </div>
        </Card>

        <div className="grid min-h-0 grid-cols-[1.15fr_1fr] gap-2.5">
          <VehicleRoster
            vehicles={vehicles}
            elapsedMs={elapsed}
            selectedId={selectedId}
            onSelect={pickFromList}
            pending={snapshot.isPending}
            failed={snapshot.isError}
            onRetry={() => {
              void snapshot.refetch();
            }}
          />

          <SituationOverview overview={overview} />
        </div>
      </div>

      <div className="flex min-h-0 flex-col gap-2.5">
        <AlertFeed
          alerts={alerts.data?.alerts ?? []}
          pending={mayReadAlerts && alerts.isPending}
          failed={alerts.isError}
          onRetry={() => {
            void alerts.refetch();
          }}
          onPick={pickFromList}
        />

        {mayReadMessages ? (
          <TacticalMessaging
            vehicles={vehicles}
            selectedId={selectedId}
            onSelect={pickFromList}
            focusNonce={contactNonce}
          />
        ) : null}

        <LinkStatusPanel overview={overview} />
      </div>
    </div>
  );
}
