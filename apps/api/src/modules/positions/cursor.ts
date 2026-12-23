// Curseur de pagination de l'historique.
//
// Opaque au client, et volontairement. Il porte la clé de tri — instant de la
// trame et terminal émetteur — ce qui est un détail d'implémentation : le jour
// où le tri change, un curseur lisible aurait été interprété par le frontend, et
// c'est lui qu'il faudrait corriger.
//
// Encodé en base64url, sans signature. Il n'y a rien à protéger : un curseur
// falsifié ne déplace la lecture qu'à l'intérieur d'une fenêtre déjà autorisée —
// le véhicule et sa visibilité sont contrôlés à chaque requête, indépendamment
// du curseur. Un curseur illisible est refusé en 422, pas ignoré : reprendre
// silencieusement au début ferait boucler un client qui pagine.

import { HttpError } from '../../http/errors';
import type { PositionCursor } from './repository';

/** Séparateur impossible dans un instant ISO comme dans un UUID. */
const SEPARATOR = '|';

export function encodeCursor(cursor: PositionCursor): string {
  const raw = `${cursor.deviceTime.toISOString()}${SEPARATOR}${cursor.deviceId}`;

  return Buffer.from(raw, 'utf8').toString('base64url');
}

/**
 * Décode un curseur, ou refuse la requête.
 *
 * Le refus est une 422 avec le même code que le reste de la validation : du
 * point de vue de l'appelant, un curseur inexploitable est un paramètre
 * invalide.
 */
export function decodeCursor(value: string): PositionCursor {
  const raw = Buffer.from(value, 'base64url').toString('utf8');
  const [time, deviceId, ...rest] = raw.split(SEPARATOR);

  const deviceTime = time === undefined ? new Date(Number.NaN) : new Date(time);

  if (
    rest.length > 0 ||
    deviceId === undefined ||
    deviceId.length === 0 ||
    Number.isNaN(deviceTime.getTime())
  ) {
    throw new HttpError(422, 'VALIDATION_FAILED', 'requête invalide', {
      details: [{ path: 'cursor', message: 'curseur illisible' }],
      logDetail: 'curseur de pagination non décodable',
    });
  }

  return { deviceTime, deviceId };
}
