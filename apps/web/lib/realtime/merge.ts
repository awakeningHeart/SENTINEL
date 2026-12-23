import { vehicleStatus } from '@sentinel/shared';
import type { FleetPosition, FleetSnapshot, FleetVehicle, PositionUpdate } from '@sentinel/shared';

export type MergeResult = {
  readonly snapshot: FleetSnapshot;
  /**
   * Véhicules reçus sur le fil mais absents de l'instantané.
   *
   * Une position ne porte pas d'indicatif, ni de type, ni d'unité : on ne peut
   * pas inventer la ligne manquante. L'appelant recharge l'instantané complet,
   * qui est la seule source du **répertoire** de la flotte. Sans cela, un
   * véhicule mis en service pendant qu'un poste est ouvert n'apparaîtrait qu'au
   * prochain rechargement de page.
   */
  readonly unknown: readonly string[];
};

/** Instant d'un horodatage ISO, ou `null` s'il est illisible. */
function instant(iso: string): number | null {
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * Ne garde qu'une position par véhicule, la plus récente au sens du terminal.
 *
 * Le serveur le fait déjà (`position-feed.ts` retient le dernier `deviceTime`
 * diffusé par véhicule), et cette reprise n'est pas une méfiance : elle couvre
 * un cas que le serveur ne peut pas fermer. Après une reconnexion, le client
 * demande un rattrapage ; la réponse peut arriver **après** un lot temps réel
 * plus récent, les deux empruntant des chemins différents. Sans cette garde, le
 * marqueur reculerait.
 */
function newest(positions: readonly PositionUpdate[]): Map<string, PositionUpdate> {
  const kept = new Map<string, PositionUpdate>();

  for (const position of positions) {
    const at = instant(position.deviceTime);
    if (at === null) continue;

    const held = kept.get(position.vehicleId);
    const heldAt = held === undefined ? null : instant(held.deviceTime);

    if (heldAt === null || at > heldAt) kept.set(position.vehicleId, position);
  }

  return kept;
}

/**
 * Position mise à jour à partir d'une trame du fil.
 *
 * `batteryPct` et `ignition` sont **repris de la position précédente** : le fil
 * ne les transporte pas — sa charge utile est « de quoi déplacer un marqueur,
 * rien de plus » (`PositionUpdate`). Les remettre à `null` ferait disparaître la
 * batterie de la fiche véhicule à la première trame reçue, et l'opérateur y
 * lirait « non rapportée » alors qu'elle est simplement plus ancienne que la
 * position.
 */
function fromUpdate(
  update: PositionUpdate,
  atMs: number,
  previous: FleetPosition | null,
): FleetPosition {
  const deviceMs = instant(update.deviceTime);
  const serverMs = instant(update.serverTime);

  return {
    lat: update.lat,
    lon: update.lon,
    deviceTime: update.deviceTime,
    serverTime: update.serverTime,
    // Différences entre deux instants **du serveur** : l'horloge du poste
    // n'entre pas dans le calcul, exactement comme le fait `/fleet/snapshot`.
    ageMs: deviceMs === null ? 0 : Math.max(0, atMs - deviceMs),
    receivedAgeMs: serverMs === null ? 0 : Math.max(0, atMs - serverMs),
    speedKmh: update.speedKmh,
    headingDeg: update.headingDeg,
    batteryPct: previous?.batteryPct ?? null,
    ignition: previous?.ignition ?? null,
  };
}

/** Fait vieillir une position du temps dont la référence a avancé. */
function aged(position: FleetPosition, driftMs: number): FleetPosition {
  if (driftMs === 0) return position;

  return {
    ...position,
    ageMs: position.ageMs + driftMs,
    receivedAgeMs: position.receivedAgeMs + driftMs,
  };
}

/**
 * Applique un lot de positions à un instantané de flotte.
 *
 * Le résultat est un instantané complet et cohérent, tel que le serveur
 * l'aurait produit à l'instant `at` : c'est ce qui permet de le remettre dans
 * le cache de requêtes et de laisser la carte, le panneau et la fiche continuer
 * à le lire sans rien savoir du fil.
 *
 * **Deux rebasages, et le second est celui qu'on oublie.** Les véhicules
 * touchés par le lot reçoivent des âges calculés depuis `at`. Les autres — ceux
 * qui n'ont rien émis — doivent vieillir de l'écart entre l'ancien
 * `generatedAt` et `at`, sans quoi leurs âges resteraient figés à la génération
 * de l'instantané pendant que la référence, elle, avance : un véhicule silencieux
 * depuis une heure afficherait indéfiniment l'âge qu'il avait au chargement de
 * la page.
 *
 * Le statut est recalculé pour tout le monde, par la même fonction partagée que
 * l'API.
 */
export function applyPositionBatch(
  snapshot: FleetSnapshot,
  at: string,
  positions: readonly PositionUpdate[],
): MergeResult {
  const atMs = instant(at);
  const previousMs = instant(snapshot.generatedAt);

  // Instant d'émission illisible : rien à faire de ce lot, et surtout pas
  // rebaser tous les âges sur `NaN`.
  if (atMs === null || previousMs === null) return { snapshot, unknown: [] };

  /*
   * Une seule référence pour tout l'instantané, et c'est le plus récent des
   * deux instants.
   *
   * Un lot peut arriver daté d'avant l'instantané — une réponse de rattrapage
   * doublée par un lot temps réel, par exemple. Prendre `at` tel quel ferait
   * cohabiter des âges calculés depuis deux instants différents : les
   * véhicules touchés paraîtraient plus vieux que les autres, sans raison
   * visible. Le maximum des deux garde un instantané homogène et ne recule
   * jamais.
   */
  const refMs = Math.max(atMs, previousMs);
  const generatedAt = refMs === previousMs ? snapshot.generatedAt : at;
  const driftMs = refMs - previousMs;

  const updates = newest(positions);
  const seen = new Set<string>();

  const vehicles: FleetVehicle[] = snapshot.vehicles.map((vehicle) => {
    const update = updates.get(vehicle.vehicleId);
    if (update !== undefined) seen.add(vehicle.vehicleId);

    const previous = vehicle.lastPosition;
    const updateMs = update === undefined ? null : instant(update.deviceTime);
    const previousDeviceMs = previous === null ? null : instant(previous.deviceTime);

    // Une trame plus ancienne que celle déjà connue est ignorée : c'est le
    // rattrapage qui double un lot temps réel.
    const advances =
      update !== undefined &&
      updateMs !== null &&
      (previousDeviceMs === null || updateMs > previousDeviceMs);

    const lastPosition =
      advances && update !== undefined
        ? fromUpdate(update, refMs, previous)
        : previous === null
          ? null
          : aged(previous, driftMs);

    return {
      ...vehicle,
      lastPosition,
      status: vehicleStatus({
        isActive: vehicle.isActive,
        positionAgeMs: lastPosition?.ageMs ?? null,
      }),
    };
  });

  const unknown = [...updates.keys()].filter((vehicleId) => !seen.has(vehicleId));

  return {
    snapshot: { generatedAt, vehicles },
    unknown,
  };
}
