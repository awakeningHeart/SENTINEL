// Arguments de ligne de commande, validés par Zod.
//
// Une frontière comme une autre : `--vehicles=douze` doit produire un message
// clair au lancement, pas une flotte de `NaN` véhicules découverte trois
// minutes plus tard.

import { z } from 'zod';

import { SCENARIO_NAMES } from './scenarios';

const schema = z.object({
  /** Taille de la flotte. Bornée par le nombre de terminaux du seed. */
  vehicles: z.coerce.number().int().min(1).max(200).default(12),

  scenario: z.enum(SCENARIO_NAMES).default('nominal'),

  /**
   * Bornes de l'intervalle d'émission, en secondes (10 à 60 s).
   * Chaque trame tire son délai dans cet intervalle — un rythme parfaitement
   * régulier ne ressemble à aucune flotte réelle.
   */
  'interval-min': z.coerce.number().int().min(1).max(3_600).default(10),
  'interval-max': z.coerce.number().int().min(1).max(3_600).default(60),

  /** Bruit GPS en mètres (±5 m). */
  noise: z.coerce.number().min(0).max(500).default(5),

  /** Durée de la course en secondes ; 0 pour tourner jusqu'à Ctrl+C. */
  duration: z.coerce.number().int().min(0).default(0),

  /** Centre de la zone, `lat,lon`. Par défaut Niamey. */
  center: z
    .string()
    .default('13.51,2.11')
    .transform((value, ctx) => {
      const [lat, lon] = value.split(',').map(Number);

      if (
        lat === undefined ||
        lon === undefined ||
        !Number.isFinite(lat) ||
        !Number.isFinite(lon)
      ) {
        ctx.addIssue({ code: 'custom', message: 'attendu « lat,lon », par exemple 13.51,2.11' });
        return z.NEVER;
      }

      return { lat, lon };
    }),

  /** Service d'ingestion visé. Déduit d'`INGEST_PORT` si absent. */
  url: z.url({ protocol: /^https?$/ }).optional(),

  /** Graine du générateur aléatoire : à graine égale, course identique. */
  seed: z.coerce
    .number()
    .int()
    .default(() => Math.floor(Math.random() * 2 ** 31)),
});

export type SimulatorOptions = z.infer<typeof schema> & { help: boolean };

export const HELP = `
Simulateur de flotte SENTINEL

  pnpm sim -- [options]

Options
  --vehicles=N          nombre de véhicules (défaut 12, limité aux terminaux du seed)
  --scenario=NOM        ${SCENARIO_NAMES.join(' | ')}
  --interval-min=SEC    délai minimal entre deux trames (défaut 10)
  --interval-max=SEC    délai maximal entre deux trames (défaut 60)
  --noise=M             bruit GPS en mètres (défaut 5)
  --duration=SEC        durée de la course ; 0 = jusqu'à Ctrl+C (défaut 0)
  --center=LAT,LON      centre de la zone (défaut 13.51,2.11 — Niamey)
  --url=URL             service d'ingestion (défaut http://localhost:INGEST_PORT)
  --seed=N              graine aléatoire, pour rejouer une course à l'identique
  --help                affiche cette aide

Les clés de terminal sont lues dans devices.local.json, produit par « pnpm db:seed ».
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

export function parseArgs(argv: string[]): SimulatorOptions {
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

  if (parsed.data['interval-min'] > parsed.data['interval-max']) {
    throw new CliError('--interval-min doit être inférieur ou égal à --interval-max');
  }

  return { ...parsed.data, help: false };
}
