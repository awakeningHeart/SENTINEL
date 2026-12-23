// Écriture d'un message remonté par un terminal (TASKS.md 3.6).
//
// SQL brut : `geom` est une colonne PostGIS, et la position d'émission est
// obligatoire pour un message de véhicule (PRD.md §2 F4).
//
// `ON CONFLICT DO NOTHING` sur `(device_id, device_time)` porte l'idempotence,
// exactement comme pour les positions. Un terminal qui vide sa
// file locale après une coupure rejoue les messages dont il n'a pas reçu
// l'accusé ; sans cette clause, le poste verrait la même demande de renfort
// trois fois — et une console qui répète les demandes est une console qu'on
// finit par ignorer.

import { getDb } from '@sentinel/db';
import type { MessageCode } from '@sentinel/shared';

/** Un message prêt à être écrit : validé, rattaché à son terminal. */
export type StorableMessage = {
  deviceId: string;
  code: MessageCode;
  body: string | null;
  deviceTime: Date;
  serverTime: Date;
  lat: number;
  lon: number;
};

export type StoreMessageResult = {
  stored: number;
  /** 1 si le message était déjà connu — un rejeu, pas un doublon. */
  duplicates: number;
};

/**
 * Écrit le message, en ignorant celui déjà connu.
 *
 * Ni `vehicle_id` ni `sender_user_id` : le premier est dérivé en base par le
 * trigger `messages_resolve_vehicle`, le second n'existe pas — l'expéditeur est
 * un équipage, pas un compte de la console.
 */
export async function storeMessage(message: StorableMessage): Promise<StoreMessageResult> {
  const inserted = await getDb().$queryRaw<{ id: string }[]>`
    INSERT INTO messages (
      id, code, body, direction, device_id, device_time, server_time, geom, status
    ) VALUES (
      gen_random_uuid(),
      ${message.code}::message_code,
      ${message.body},
      'VEHICULE_VERS_PC'::direction,
      ${message.deviceId}::uuid,
      ${message.deviceTime}::timestamptz,
      ${message.serverTime}::timestamptz,
      ST_SetSRID(ST_MakePoint(${message.lon}, ${message.lat}), 4326)::geography,
      'ENVOYE'::message_status
    )
    ON CONFLICT (device_id, device_time) DO NOTHING
    RETURNING id`;

  return { stored: inserted.length, duplicates: inserted.length === 0 ? 1 : 0 };
}
