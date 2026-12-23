// Annuaire véhicule → unité, mémorisé (TASKS.md 4.3).
//
// Le trigger publie `vehicleId` ; la diffusion a besoin de `unitId` pour
// choisir la room. Sans mémorisation, chaque lot de 500 ms coûterait une
// requête — et le regroupement, qui existe pour épargner le réseau,
// dépenserait en base ce qu'il économise sur le fil.
//
// La mémorisation est bornée dans le temps pour la même raison que
// l'arborescence des unités (`visible-units.ts`) : un véhicule réaffecté à une
// autre unité continuerait sinon d'être diffusé à l'ancienne. C'est un défaut
// de cloisonnement, pas un simple retard d'affichage — d'où le même délai
// qu'ailleurs, une minute, et non les cinq ou dix minutes qu'un cache de
// données stables autoriserait.
//
// Les entrées sont demandées par lots, jamais une par une : les manquants d'une
// même période partent en une seule requête.

import type { RealtimeRepository } from './repository';

/**
 * Durée de mémorisation d'une affectation.
 *
 * Alignée sur `AUTH_UNIT_SCOPE_TTL_SECONDS` : les deux caches portent la même
 * donnée — l'organigramme — et un cloisonnement dont la prise d'effet
 * dépendrait du chemin emprunté serait indéfendable.
 */
export const VEHICLE_UNIT_TTL_MS = 60_000;

export type VehicleDirectory = {
  /** Unité de chacun de ces véhicules, mémorisée quand elle est connue. */
  unitOf(vehicleIds: readonly string[]): Promise<Map<string, string>>;
  /** Oublie tout — après une réorganisation, ou en test. */
  reset(): void;
};

export type DirectoryOptions = {
  repository: RealtimeRepository;
  ttlMs?: number;
  now?: () => number;
};

type Entry = { unitId: string; expiresAt: number };

export function createVehicleDirectory(options: DirectoryOptions): VehicleDirectory {
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? VEHICLE_UNIT_TTL_MS;
  const cache = new Map<string, Entry>();

  return {
    async unitOf(vehicleIds: readonly string[]): Promise<Map<string, string>> {
      const resolved = new Map<string, string>();
      const missing: string[] = [];
      const at = now();

      for (const vehicleId of vehicleIds) {
        const entry = cache.get(vehicleId);

        if (entry && entry.expiresAt > at) resolved.set(vehicleId, entry.unitId);
        else missing.push(vehicleId);
      }

      if (missing.length === 0) return resolved;

      const fetched = await options.repository.unitOfVehicles(missing);

      for (const [vehicleId, unitId] of fetched) {
        resolved.set(vehicleId, unitId);
        if (ttlMs > 0) cache.set(vehicleId, { unitId, expiresAt: at + ttlMs });
      }

      // Les identifiants restés introuvables ne sont pas mémorisés comme
      // absents : une position peut précéder de peu la création du véhicule
      // dans une base en cours de seed, et un « inconnu » gravé pour une minute
      // ferait disparaître ce véhicule de la carte tout ce temps. Le coût de
      // l'oubli est une requête par période, sur un cas qui ne dure pas.
      return resolved;
    },

    reset(): void {
      cache.clear();
    },
  };
}
