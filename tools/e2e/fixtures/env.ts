// Charge le `.env` de la racine dans `process.env` (TASKS.md 8.5).
//
// `apps/api` et `apps/ingest` reçoivent le leur via `tsx --env-file=../../.env` ;
// Playwright n'offre pas cet équivalent. Même geste qu'`apps/web/next.config.ts`
// (`loadRootEnv`) plutôt qu'une dépendance `dotenv` de plus : un fichier de
// quelques lignes `CLE=valeur`, pas un format à couvrir en généralité.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function loadRootEnv(): void {
  let text: string;

  try {
    text = readFileSync(join(import.meta.dirname, '..', '..', '..', '.env'), 'utf8');
  } catch {
    // Absent en intégration continue : les valeurs déjà présentes dans
    // l'environnement du processus suffisent alors.
    return;
  }

  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (match === null) continue;

    const [, key, raw] = match;
    if (key === undefined || raw === undefined) continue;

    // L'environnement du processus l'emporte toujours, comme dans
    // `next.config.ts` : une variable posée à la ligne de commande ne doit
    // jamais être écrasée par le fichier.
    process.env[key] ??= raw
      .replace(/^["']|["']$/g, '')
      .replace(/\s+#.*$/, '')
      .trim();
  }
}
