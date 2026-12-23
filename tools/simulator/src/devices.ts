// Lecture des clés de terminal produites par le seed.
//
// Le simulateur ne fabrique aucune clé et n'en connaît aucune : il lit
// `devices.local.json`, écrit par « pnpm db:seed », régénéré à chaque
// exécution et ignoré par git (SECURITY.md §7). Aucun secret dans le dépôt,
// aucun secret dans ce fichier source.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { z } from 'zod';

const schema = z.object({
  terminaux: z
    .array(
      z.object({
        serial: z.string(),
        callSign: z.string(),
        prefix: z.string(),
        key: z.string(),
      }),
    )
    .min(1),
});

export type DeviceCredential = z.infer<typeof schema>['terminaux'][number];

export class MissingDevicesError extends Error {}

/** Racine du dépôt, depuis `tools/simulator/src`. */
const KEY_FILE = join(import.meta.dirname, '..', '..', '..', 'devices.local.json');

export function loadDevices(path: string = KEY_FILE): DeviceCredential[] {
  let raw: string;

  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    throw new MissingDevicesError(
      `clés de terminal introuvables (${path}).\n` +
        'Lancer « pnpm db:seed » : il crée la flotte de démonstration et écrit ce fichier.',
    );
  }

  const parsed = schema.safeParse(JSON.parse(raw));
  if (!parsed.success) {
    throw new MissingDevicesError(
      `${path} est illisible ou d'un format inattendu. Relancer « pnpm db:seed ».`,
    );
  }

  return parsed.data.terminaux;
}
