// Envoi des trames au service d'ingestion.
//
// Le simulateur se comporte comme un vrai terminal : il ne jette rien. Un
// envoi refusé pour cause de débit, ou perdu par le réseau, laisse le lot dans
// la file locale et sera rejoué — ce qui met précisément à l'épreuve
// l'idempotence de l'ingestion.

import type { WireFrame } from './vehicle';

/** Ce que renvoie `POST /ingest/positions` (tâche 1.6). */
export type IngestOutcome = {
  received: number;
  stored: number;
  duplicates: number;
  rejected: number;
};

export type SendResult =
  | { status: 'accepted'; outcome: IngestOutcome }
  /** Débit dépassé : le lot est conservé et représenté plus tard. */
  | { status: 'throttled'; retryAfterMs: number }
  /** Refus définitif — clé invalide, lot hors gabarit : le rejouer ne servirait à rien. */
  | { status: 'refused'; httpStatus: number }
  /** Panne de liaison : exactement ce qu'un terminal doit savoir encaisser. */
  | { status: 'unreachable'; reason: string };

export type Transport = (key: string, frames: WireFrame[]) => Promise<SendResult>;

export function createTransport(baseUrl: string): Transport {
  const endpoint = new URL('/ingest/positions', baseUrl).toString();

  return async function send(key: string, frames: WireFrame[]): Promise<SendResult> {
    let response: Response;

    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Device-Key': key },
        body: JSON.stringify(frames),
      });
    } catch (error) {
      return { status: 'unreachable', reason: error instanceof Error ? error.message : 'inconnue' };
    }

    if (response.status === 429) {
      const header = response.headers.get('Retry-After');
      const seconds = header === null ? 1 : Number.parseInt(header, 10);

      return {
        status: 'throttled',
        retryAfterMs: (Number.isFinite(seconds) ? seconds : 1) * 1_000,
      };
    }

    if (!response.ok) return { status: 'refused', httpStatus: response.status };

    return { status: 'accepted', outcome: (await response.json()) as IngestOutcome };
  };
}
