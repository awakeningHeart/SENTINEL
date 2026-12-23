import { parseEnv } from '@sentinel/shared';
import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

  /**
   * Port d'ingestion — le seul exposé au réseau des terminaux
   * (SECURITY.md §4).
   */
  INGEST_PORT: z.coerce.number().int().min(1).max(65535).default(4001),

  DATABASE_URL: z
    .string()
    .min(1)
    .refine((v) => v.startsWith('postgresql://') || v.startsWith('postgres://'), {
      message: 'doit être une URL de connexion PostgreSQL',
    }),

  /**
   * Plafond de trames acceptées par terminal et par minute (SECURITY.md §2).
   * Compté en positions, pas en requêtes : un lot différé peut légitimement
   * contenir des dizaines de points (scénario rafale-differee).
   */
  INGEST_RATE_LIMIT_PER_MIN: z.coerce.number().int().positive().default(60),

  /**
   * Réserve de positions qu'un terminal peut remonter d'un coup, au-delà de
   * son débit soutenu.
   *
   * Le scénario `rafale-differee` accumule une demi-heure de
   * points hors ligne, puis les renvoie en une fois : sans cette réserve, le
   * plafond de 60 positions par minute rejetterait tout rattrapage un peu
   * long. 600 couvre environ dix minutes de coupure à une trame par seconde.
   */
  INGEST_RATE_LIMIT_BURST: z.coerce.number().int().positive().default(600),
});

export const env = parseEnv('ingest', schema);
export type Env = typeof env;
