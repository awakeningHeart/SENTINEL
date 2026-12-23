// Arguments du test de charge, validés par Zod.
//
// Les valeurs par défaut sont celles de TASKS.md 4.6 : 20 clients, 200
// véhicules, une trame toutes les dix secondes. Lancer l'outil sans argument
// exécute donc exactement la mesure demandée.

import { z } from 'zod';

const schema = z.object({
  /** Postes de commandement simulés, chacun avec son socket. */
  clients: z.coerce.number().int().min(1).max(500).default(20),

  /** Véhicules émetteurs. */
  vehicles: z.coerce.number().int().min(1).max(2_000).default(200),

  /** Intervalle d'émission par véhicule, en secondes. */
  interval: z.coerce.number().int().min(1).max(600).default(10),

  /** Durée de la mesure, en secondes. */
  duration: z.coerce.number().int().min(5).max(3_600).default(60),

  /** API visée. Le port par défaut est celui de l'API en développement. */
  api: z.url({ protocol: /^https?$/ }).default('http://localhost:4000'),

  /**
   * Conserve la flotte synthétique après la mesure.
   *
   * Utile pour enchaîner deux courses sans repayer la création des 200
   * véhicules ; à ne pas laisser traîner, ces véhicules apparaissent dans
   * l'instantané de flotte comme les autres.
   */
  keep: z.stringbool().default(false),
});

export type LoadTestOptions = z.infer<typeof schema> & { help: boolean };

export const HELP = `
Test de charge du flux temps réel SENTINEL (TASKS.md 4.6)

  pnpm loadtest -- [options]

Options
  --clients=N     postes connectés en Socket.IO (défaut 20)
  --vehicles=N    véhicules émetteurs (défaut 200)
  --interval=SEC  intervalle d'émission par véhicule (défaut 10)
  --duration=SEC  durée de la mesure (défaut 60)
  --api=URL       API visée (défaut http://localhost:4000)
  --keep          conserve la flotte synthétique en base après la course
  --help          affiche cette aide

Prérequis : « pnpm db:up && pnpm db:deploy && pnpm db:seed », et l'API démarrée.
L'outil crée sa propre flotte et son propre compte, puis les retire.
`.trimStart();

/** `--clé=valeur` et `--drapeau`. Une valeur absente vaut « présent ». */
function tokenize(argv: string[]): Record<string, string> {
  const parsed: Record<string, string> = {};

  for (const argument of argv) {
    if (!argument.startsWith('--')) continue;

    const [key, ...rest] = argument.slice(2).split('=');
    if (key === undefined || key.length === 0) continue;

    parsed[key] = rest.length > 0 ? rest.join('=') : 'true';
  }

  return parsed;
}

export class CliError extends Error {}

export function parseArgs(argv: string[]): LoadTestOptions {
  const tokens = tokenize(argv);

  if (tokens['help'] !== undefined) {
    return { ...schema.parse({}), help: true };
  }

  const unknown = Object.keys(tokens).filter((key) => !(key in schema.shape));
  if (unknown.length > 0) {
    throw new CliError(`option inconnue : --${unknown.join(', --')}`);
  }

  const parsed = schema.safeParse(tokens);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `--${issue.path.join('.')} : ${issue.message}`)
      .join('\n  ');

    throw new CliError(`arguments invalides :\n  ${detail}`);
  }

  return { ...parsed.data, help: false };
}
