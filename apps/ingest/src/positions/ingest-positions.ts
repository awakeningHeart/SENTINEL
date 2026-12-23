// Traitement d'une remontée de positions (PRD.md §2 F1, ARCHITECTURE.md §2).
//
// Le principe qui gouverne tout ce fichier : **une trame n'est jamais perdue
// en silence**. Elle est écrite, écartée comme doublon, ou rangée en
// `dead_letter` avec son motif. Il n'y a pas de quatrième issue.
//
// Corollaire : une trame invalide n'invalide pas ses voisines. Un lot différé
// de trente points dont un seul est aberrant en écrit vingt-neuf — refuser le
// lot entier pour un point perdrait vingt-neuf positions bonnes.

import type { PositionFrame } from '@sentinel/shared';
import type { ZodType } from 'zod';

import type { RejectedFrame, StorablePosition, StoreResult } from './repository';

/** Longueur maximale d'un motif : un rebut sert au diagnostic, pas à l'archivage. */
const MAX_REASON_LENGTH = 500;

export type AuthenticatedDevice = {
  id: string;
  keyPrefix: string;
};

export type IngestOutcome = {
  received: number;
  stored: number;
  duplicates: number;
  rejected: number;
};

export type PositionIngestorDependencies = {
  /** Schéma de trame, construit sur l'horloge du service (`@sentinel/shared`). */
  frameSchema: ZodType<PositionFrame, unknown>;
  storePositions: (positions: StorablePosition[]) => Promise<StoreResult>;
  recordDeadLetters: (frames: RejectedFrame[]) => Promise<void>;
};

export type PositionIngestor = (
  body: unknown,
  device: AuthenticatedDevice,
) => Promise<IngestOutcome>;

/**
 * Met un refus en mots, sans recopier la charge utile.
 *
 * Le motif est lu par un opérateur dans le tableau de bord santé : il doit
 * dire *quel champ* et *pourquoi*. La valeur fautive, elle, est déjà conservée
 * dans `rawPayload` — l'écrire deux fois n'apprendrait rien et risquerait de
 * faire remonter des coordonnées là où on ne les attend pas.
 */
function describeIssues(issues: { path: PropertyKey[]; message: string }[]): string {
  const detail = issues
    .map((issue) => {
      const field = issue.path.length > 0 ? issue.path.join('.') : 'trame';
      return `${field} : ${issue.message}`;
    })
    .join(' ; ');

  return `INVALID_FRAME — ${detail}`.slice(0, MAX_REASON_LENGTH);
}

export function createPositionIngestor(deps: PositionIngestorDependencies): PositionIngestor {
  return async function ingest(body: unknown, device: AuthenticatedDevice) {
    // Une trame seule ou un lot : les remontées différées arrivent groupées
    // (PRD.md §2 F1). Le reste du traitement ne fait plus la différence.
    const rawFrames: unknown[] = Array.isArray(body) ? body : [body];

    const valid: StorablePosition[] = [];
    const rejected: RejectedFrame[] = [];

    for (const raw of rawFrames) {
      const parsed = deps.frameSchema.safeParse(raw);

      if (!parsed.success) {
        rejected.push({
          rawPayload: raw,
          reason: describeIssues(parsed.error.issues),
          deviceKeyPrefix: device.keyPrefix,
        });
        continue;
      }

      const frame = parsed.data;

      // Le terminal se réclame d'un autre identifiant que celui de sa clé.
      // Jamais un incident bénin : c'est une erreur de configuration, ou une
      // tentative d'écrire l'historique d'un autre véhicule.
      if (frame.deviceId !== undefined && frame.deviceId !== device.id) {
        rejected.push({
          rawPayload: raw,
          reason: "DEVICE_MISMATCH — la trame se réclame d'un autre terminal que sa clé",
          deviceKeyPrefix: device.keyPrefix,
        });
        continue;
      }

      valid.push({
        // Toujours le terminal authentifié, jamais celui annoncé dans le corps.
        // Le véhicule, lui, n'est pas de notre ressort : la base le dérive de
        // l'affectation en vigueur à `deviceTime`.
        deviceId: device.id,
        deviceTime: frame.deviceTime,
        lat: frame.lat,
        lon: frame.lon,
        speedKmh: frame.speedKmh ?? null,
        headingDeg: frame.headingDeg ?? null,
        hdop: frame.hdop ?? null,
        batteryPct: frame.batteryPct ?? null,
        ignition: frame.ignition ?? null,
        seq: frame.seq ?? null,
      });
    }

    // Les positions d'abord : c'est l'écriture idempotente. Si le rebut échoue
    // ensuite, la requête part en erreur, le terminal rejoue son lot, les
    // positions sont écartées comme doublons et le rebut est écrit. La séquence
    // converge ; l'ordre inverse dupliquerait les rebuts à chaque tentative.
    const result = await deps.storePositions(valid);
    await deps.recordDeadLetters(rejected);

    return {
      received: rawFrames.length,
      stored: result.stored,
      duplicates: result.duplicates,
      rejected: rejected.length,
    };
  };
}
