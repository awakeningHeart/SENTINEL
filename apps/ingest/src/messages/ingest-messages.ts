// Traitement d'un message remonté par un terminal (TASKS.md 3.6, PRD.md §2 F4).
//
// Même principe que pour les positions : **un message n'est jamais perdu en
// silence**. Il est écrit, écarté comme doublon, ou rangé en `dead_letter` avec
// son motif. Rien d'autre.
//
// Deux différences avec l'ingestion de positions, et elles tiennent au sens de
// l'objet :
//
//   - un message arrive **seul**. Un équipage n'émet pas de lot de messages
//     comme un terminal émet un lot de positions ; accepter un tableau ici
//     inviterait à des envois groupés que rien ne demande ;
//   - la position est **obligatoire** (« un message porte toujours la position au
//     moment de l'envoi »). Une demande de renfort sans position n'indique pas
//     où envoyer le renfort.

import type { IngestMessageInput } from '@sentinel/shared';
import type { ZodType } from 'zod';

import type { AuthenticatedDevice } from '../positions/ingest-positions';
import type { RejectedFrame } from '../positions/repository';
import type { StorableMessage, StoreMessageResult } from './repository';

const MAX_REASON_LENGTH = 500;

export type MessageIngestOutcome = {
  stored: number;
  duplicates: number;
  rejected: number;
};

export type MessageIngestorDependencies = {
  messageSchema: ZodType<IngestMessageInput, unknown>;
  storeMessage: (message: StorableMessage) => Promise<StoreMessageResult>;
  recordDeadLetters: (frames: RejectedFrame[]) => Promise<void>;
  /** Horloge du service : la fraîcheur d'un message se juge par rapport à maintenant. */
  now?: () => Date;
};

export type MessageIngestor = (
  body: unknown,
  device: AuthenticatedDevice,
) => Promise<MessageIngestOutcome>;

/** Met un refus en mots, sans recopier la charge utile (voir `ingest-positions`). */
function describeIssues(issues: { path: PropertyKey[]; message: string }[]): string {
  const detail = issues
    .map(
      (issue) => `${issue.path.length > 0 ? issue.path.join('.') : 'message'} : ${issue.message}`,
    )
    .join(' ; ');

  return `INVALID_MESSAGE — ${detail}`.slice(0, MAX_REASON_LENGTH);
}

export function createMessageIngestor(deps: MessageIngestorDependencies): MessageIngestor {
  const now = deps.now ?? ((): Date => new Date());

  return async function ingest(body: unknown, device: AuthenticatedDevice) {
    const parsed = deps.messageSchema.safeParse(body);

    if (!parsed.success) {
      await deps.recordDeadLetters([
        {
          rawPayload: body,
          reason: describeIssues(parsed.error.issues),
          deviceKeyPrefix: device.keyPrefix,
        },
      ]);

      return { stored: 0, duplicates: 0, rejected: 1 };
    }

    const message = parsed.data;

    const result = await deps.storeMessage({
      // Toujours le terminal authentifié : le corps ne le nomme pas, et c'est
      // voulu. Le véhicule est dérivé en base par `messages_resolve_vehicle`, à
      // partir de l'affectation en vigueur à `deviceTime` (SECURITY.md §2).
      deviceId: device.id,
      code: message.code,
      body: message.body ?? null,
      deviceTime: new Date(message.deviceTime),
      serverTime: now(),
      lat: message.lat,
      lon: message.lon,
    });

    return { stored: result.stored, duplicates: result.duplicates, rejected: 0 };
  };
}
