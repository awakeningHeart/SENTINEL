// Accès en base pour l'authentification des terminaux.
//
// Une seule requête, sur l'index unique `devices.key_prefix` : le service
// d'ingestion ne lit rien d'autre de la base des utilisateurs ni du journal
// d'audit, conformément au cloisonnement de SECURITY.md §2.

import { getDb } from '@sentinel/db';

import type { DeviceRecord, FindDeviceByPrefix } from './authenticator';

export const findDeviceByPrefix: FindDeviceByPrefix = async (
  prefix: string,
): Promise<DeviceRecord | null> =>
  getDb().device.findUnique({
    where: { keyPrefix: prefix },
    // Strictement ce que l'authentification vérifie. Le reste de la fiche
    // terminal n'a pas à transiter par le service exposé au terrain.
    select: { id: true, keyHash: true, isRevoked: true },
  });
