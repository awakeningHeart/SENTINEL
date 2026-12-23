// Écriture des positions et du rebut, en SQL brut.
//
// Prisma ne sait pas renseigner `geom` (colonne PostGIS obligatoire), et un
// lot différé doit s'écrire en une seule instruction : trente allers-retours
// pour trente points rendraient le rattrapage plus coûteux que la coupure.

import { getDb, Prisma } from '@sentinel/db';

/**
 * Une position prête à être écrite : validée, rattachée à son terminal.
 *
 * Pas de `vehicleId` : le rattachement au véhicule est dérivé en base par le
 * trigger `positions_resolve_vehicle`, à partir de l'affectation qui couvrait
 * `deviceTime`. Ce service n'a ni le droit de lire les affectations, ni celui
 * de désigner un véhicule (SECURITY.md §2).
 */
export type StorablePosition = {
  deviceId: string;
  deviceTime: Date;
  lat: number;
  lon: number;
  speedKmh: number | null;
  headingDeg: number | null;
  hdop: number | null;
  batteryPct: number | null;
  ignition: boolean | null;
  seq: number | null;
};

export type RejectedFrame = {
  rawPayload: unknown;
  reason: string;
  deviceKeyPrefix: string | null;
};

export type StoreResult = {
  /** Lignes réellement écrites. */
  stored: number;
  /** Trames déjà connues, écartées par la clé primaire. */
  duplicates: number;
};

/** Mois déjà garantis pendant la vie du processus, pour ne pas les redemander. */
const ensuredMonths = new Set<string>();

function monthKey(date: Date): string {
  return `${date.getUTCFullYear()}-${date.getUTCMonth()}`;
}

/**
 * Garantit l'existence des partitions couvrant le lot.
 *
 * La fenêtre ouverte au déploiement (tâche 1.2) finit par être dépassée, et une
 * trame vieille de 48 h peut tomber dans le mois précédent. Sans partition,
 * l'insertion échoue pour le lot entier.
 */
async function ensurePartitions(positions: StorablePosition[]): Promise<void> {
  const db = getDb();

  for (const position of positions) {
    const key = monthKey(position.deviceTime);
    if (ensuredMonths.has(key)) continue;

    await db.$queryRaw`SELECT "partitions"."ensure_positions_month"(${position.deviceTime})`;
    ensuredMonths.add(key);
  }
}

/**
 * Écrit un lot de positions, en ignorant celles déjà connues.
 *
 * `ON CONFLICT DO NOTHING` sur `(device_id, device_time)` porte l'idempotence :
 * une trame rejouée — cas normal d'une liaison qui coupe pendant l'accusé de
 * réception — n'est pas un doublon, c'est un non-événement. `RETURNING` dit
 * lesquelles ont vraiment été écrites.
 */
export async function storePositions(positions: StorablePosition[]): Promise<StoreResult> {
  if (positions.length === 0) return { stored: 0, duplicates: 0 };

  await ensurePartitions(positions);

  // Un seul paramètre JSON plutôt que dix tableaux parallèles : les types sont
  // déclarés une fois, dans la clause `AS`, et une colonne ajoutée demain ne
  // décale rien.
  const payload = JSON.stringify(
    positions.map((position) => ({
      device_id: position.deviceId,
      device_time: position.deviceTime.toISOString(),
      lat: position.lat,
      lon: position.lon,
      speed_kmh: position.speedKmh,
      heading_deg: position.headingDeg,
      hdop: position.hdop,
      battery_pct: position.batteryPct,
      ignition: position.ignition,
      seq: position.seq,
    })),
  );

  // `RETURNING` compte les lignes réellement écrites — celles qui, elles seules,
  // déclencheront le trigger de publication `position_new` (tâche 1.7).
  const inserted = await getDb().$queryRaw<{ device_time: Date }[]>`
    INSERT INTO positions (
      device_id, device_time, geom,
      speed_kmh, heading_deg, hdop, battery_pct, ignition, seq
    )
    SELECT
      frame.device_id, frame.device_time,
      ST_SetSRID(ST_MakePoint(frame.lon, frame.lat), 4326)::geography,
      frame.speed_kmh, frame.heading_deg, frame.hdop,
      frame.battery_pct, frame.ignition, frame.seq
    FROM jsonb_to_recordset(${payload}::jsonb) AS frame (
      device_id uuid, device_time timestamptz,
      lat double precision, lon double precision,
      speed_kmh real, heading_deg smallint, hdop real,
      battery_pct smallint, ignition boolean, seq integer
    )
    ON CONFLICT (device_id, device_time) DO NOTHING
    RETURNING device_time`;

  return {
    stored: inserted.length,
    duplicates: positions.length - inserted.length,
  };
}

/**
 * Range les trames refusées.
 *
 * « Jamais silencieusement perdue » (PRD.md §2 F1) : la charge brute et le
 * motif sont conservés, le préfixe de clé identifie le terminal fautif sans
 * recopier son secret.
 */
export async function recordDeadLetters(frames: RejectedFrame[]): Promise<void> {
  if (frames.length === 0) return;

  await getDb().deadLetter.createMany({
    data: frames.map((frame) => ({
      // La charge vient de `JSON.parse` : c'est une valeur JSON par
      // construction, ce que le type de Prisma ne peut pas déduire d'`unknown`.
      // `?? null` : une charge absente écrirait `DbNull` et perdrait la seule
      // trace de ce qui a été reçu.
      rawPayload: (frame.rawPayload ?? null) as Prisma.InputJsonValue,
      reason: frame.reason,
      deviceKeyPrefix: frame.deviceKeyPrefix,
    })),
  });
}
