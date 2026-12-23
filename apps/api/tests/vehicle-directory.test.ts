// Annuaire véhicule → unité (TASKS.md 4.3).
//
// Ce cache décide à qui une position est diffusée : s'il se trompe, le
// cloisonnement se trompe avec lui. D'où deux exigences vérifiées ici — il
// oublie au bout d'une minute, et il n'invente jamais d'affectation.

import { describe, expect, it, vi } from 'vitest';

import { createVehicleDirectory, VEHICLE_UNIT_TTL_MS } from '../src/realtime/directory';
import type { RealtimeRepository } from '../src/realtime/repository';
import { NIAMEY_VEHICLE, TILLABERI_VEHICLE, UNKNOWN_ID } from './helpers/fixtures';
import { NIA, TIL } from './helpers/units';

/** Dépôt qui compte ses appels : l'intérêt du cache se mesure là. */
function countingRepository(entries: Record<string, string>) {
  const calls: string[][] = [];

  const repository: RealtimeRepository = {
    unitOfVehicles(vehicleIds: readonly string[]): Promise<Map<string, string>> {
      calls.push([...vehicleIds]);

      const found = new Map<string, string>();
      for (const vehicleId of vehicleIds) {
        const unitId = entries[vehicleId];
        if (unitId !== undefined) found.set(vehicleId, unitId);
      }

      return Promise.resolve(found);
    },
    positionsSince: () => Promise.resolve([]),
  };

  return { repository, calls };
}

const FLEET = { [NIAMEY_VEHICLE.id]: NIA, [TILLABERI_VEHICLE.id]: TIL };

describe('annuaire', () => {
  it('résout un lot en une seule requête', async () => {
    const { repository, calls } = countingRepository(FLEET);
    const directory = createVehicleDirectory({ repository });

    const units = await directory.unitOf([NIAMEY_VEHICLE.id, TILLABERI_VEHICLE.id]);

    expect(units.get(NIAMEY_VEHICLE.id)).toBe(NIA);
    expect(units.get(TILLABERI_VEHICLE.id)).toBe(TIL);
    expect(calls).toHaveLength(1);
  });

  it('ne redemande pas ce qu’il connaît déjà', async () => {
    const { repository, calls } = countingRepository(FLEET);
    const directory = createVehicleDirectory({ repository });

    await directory.unitOf([NIAMEY_VEHICLE.id]);
    await directory.unitOf([NIAMEY_VEHICLE.id]);

    expect(calls).toHaveLength(1);
  });

  it('ne demande que les manquants d’un lot partiellement connu', async () => {
    const { repository, calls } = countingRepository(FLEET);
    const directory = createVehicleDirectory({ repository });

    await directory.unitOf([NIAMEY_VEHICLE.id]);
    await directory.unitOf([NIAMEY_VEHICLE.id, TILLABERI_VEHICLE.id]);

    expect(calls[1]).toEqual([TILLABERI_VEHICLE.id]);
  });

  /**
   * Un véhicule réaffecté continuerait sinon d'être diffusé à son ancienne
   * unité. C'est un défaut de cloisonnement, pas un retard d'affichage — d'où
   * le même délai que le cache d'arborescence.
   */
  it('oublie une affectation au bout d’une minute', async () => {
    const { repository, calls } = countingRepository(FLEET);
    let clock = 0;
    const directory = createVehicleDirectory({ repository, now: () => clock });

    await directory.unitOf([NIAMEY_VEHICLE.id]);

    clock = VEHICLE_UNIT_TTL_MS;
    await directory.unitOf([NIAMEY_VEHICLE.id]);

    expect(calls).toHaveLength(2);
  });

  it('oublie tout sur demande', async () => {
    const { repository, calls } = countingRepository(FLEET);
    const directory = createVehicleDirectory({ repository });

    await directory.unitOf([NIAMEY_VEHICLE.id]);
    directory.reset();
    await directory.unitOf([NIAMEY_VEHICLE.id]);

    expect(calls).toHaveLength(2);
  });
});

describe('véhicule inconnu', () => {
  it('reste absent de la table plutôt que rattaché par défaut', async () => {
    const { repository } = countingRepository(FLEET);
    const directory = createVehicleDirectory({ repository });

    const units = await directory.unitOf([UNKNOWN_ID]);

    expect(units.has(UNKNOWN_ID)).toBe(false);
  });

  /**
   * Une position peut précéder de peu la création du véhicule. Mémoriser
   * « inconnu » pour une minute le ferait disparaître de la carte tout ce
   * temps, alors que le coût de la redemande est une requête par période.
   */
  it('est redemandé à la période suivante', async () => {
    const { repository, calls } = countingRepository({});
    const directory = createVehicleDirectory({ repository });

    await directory.unitOf([NIAMEY_VEHICLE.id]);
    await directory.unitOf([NIAMEY_VEHICLE.id]);

    expect(calls).toHaveLength(2);
  });

  it('n’interroge pas la base pour un lot vide', async () => {
    const { repository, calls } = countingRepository(FLEET);
    const directory = createVehicleDirectory({ repository });

    expect(await directory.unitOf([])).toEqual(new Map());
    expect(calls).toEqual([]);
  });
});

describe('mémorisation désactivée', () => {
  it('interroge la base à chaque appel quand la durée est nulle', async () => {
    const { repository, calls } = countingRepository(FLEET);
    const directory = createVehicleDirectory({ repository, ttlMs: 0 });

    await directory.unitOf([NIAMEY_VEHICLE.id]);
    await directory.unitOf([NIAMEY_VEHICLE.id]);

    expect(calls).toHaveLength(2);
  });
});

describe('horloge par défaut', () => {
  it('mémorise sans horloge injectée', async () => {
    vi.useFakeTimers();

    try {
      const { repository, calls } = countingRepository(FLEET);
      const directory = createVehicleDirectory({ repository });

      await directory.unitOf([NIAMEY_VEHICLE.id]);
      vi.advanceTimersByTime(VEHICLE_UNIT_TTL_MS - 1);
      await directory.unitOf([NIAMEY_VEHICLE.id]);

      expect(calls).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
