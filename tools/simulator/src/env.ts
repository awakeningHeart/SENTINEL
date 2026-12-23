import { parseEnv } from '@sentinel/shared';
import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),

  /**
   * Port du service d'ingestion : le simulateur ne connaît que cette porte,
   * comme un vrai terminal. `--url` reste prioritaire, pour viser un
   * déploiement distant sans toucher au `.env`.
   */
  INGEST_PORT: z.coerce.number().int().min(1).max(65535).default(4001),
});

export const env = parseEnv('simulator', schema);
export type Env = typeof env;
