// Injection des positions (TASKS.md 4.6).
//
// Deux cents véhicules à une trame toutes les dix secondes font vingt écritures
// par seconde. Elles sont étalées plutôt qu'envoyées par vagues de deux cents :
// une vague mesurerait la capacité de PostgreSQL à absorber une rafale, pas la
// latence de diffusion d'une flotte en régime établi.
//
// Chaque trame porte comme `device_time` l'instant de son écriture. C'est ce
// qui rend la latence mesurable de bout en bout, sans horodatage supplémentaire
// à transporter : la charge diffusée contient déjà la borne de départ.

import { getDb } from '@sentinel/db';

/** Centre de la zone de simulation : Niamey. */
const CENTER = { lat: 13.51, lon: 2.11 };

export type InjectorOptions = {
  deviceIds: readonly string[];
  /** Intervalle d'émission par véhicule, en millisecondes. */
  intervalMs: number;
  durationMs: number;
  onError?: (error: Error) => void;
};

export type InjectionResult = { framesSent: number };

/**
 * Position d'un véhicule à un instant donné.
 *
 * Un mouvement circulaire lent autour du centre : les coordonnées changent à
 * chaque trame — une position identique serait tout de même diffusée, mais une
 * flotte immobile ne ressemblerait à rien de ce que la carte doit rendre.
 */
function pointFor(index: number, tick: number): { lat: number; lon: number } {
  const angle = (index / 12 + tick / 60) * Math.PI * 2;

  return {
    lat: CENTER.lat + 0.05 * Math.sin(angle),
    lon: CENTER.lon + 0.05 * Math.cos(angle),
  };
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export async function inject(options: InjectorOptions): Promise<InjectionResult> {
  const db = getDb();
  const { deviceIds, intervalMs, durationMs } = options;

  if (deviceIds.length === 0) return { framesSent: 0 };

  // Délai entre deux écritures pour que chaque véhicule émette une fois par
  // intervalle : la flotte est parcourue en boucle, au rythme qui en découle.
  const stepMs = Math.max(1, Math.round(intervalMs / deviceIds.length));
  const startedAt = Date.now();
  const deadline = startedAt + durationMs;

  let framesSent = 0;
  let index = 0;
  let tick = 0;

  while (Date.now() < deadline) {
    const deviceId = deviceIds[index % deviceIds.length];
    if (deviceId === undefined) break;

    const at = new Date();
    const { lat, lon } = pointFor(index % deviceIds.length, tick);

    try {
      await db.$executeRaw`
        INSERT INTO positions (
          device_id, device_time, server_time, geom, speed_kmh, heading_deg, battery_pct, ignition
        ) VALUES (
          ${deviceId}::uuid,
          ${at}::timestamptz,
          ${at}::timestamptz,
          ST_SetSRID(ST_MakePoint(${lon}, ${lat}), 4326)::geography,
          ${45}::real, ${90}::real, ${80}::real, true
        )
        ON CONFLICT (device_id, device_time) DO NOTHING`;

      framesSent += 1;
    } catch (error) {
      options.onError?.(error instanceof Error ? error : new Error(String(error)));
    }

    index += 1;
    if (index % deviceIds.length === 0) tick += 1;

    // Cadence calée sur l'horloge de départ, et non sur un `sleep` de `stepMs`
    // après chaque écriture. La seconde forme ajouterait la durée de
    // l'insertion à chaque pas — vingt millisecondes qui, sur un pas de
    // cinquante, feraient tourner la flotte à quatorze trames par seconde au
    // lieu de vingt. L'outil mesurerait alors une charge qu'il n'a pas produite.
    const nextAt = startedAt + index * stepMs;
    await wait(Math.max(0, nextAt - Date.now()));
  }

  return { framesSent };
}
