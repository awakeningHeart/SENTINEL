// Instance unique du service (TASKS.md 8.2). Voir `apps/api/src/logger.ts` —
// même raison d'être, service isolé, même découplage volontaire de `./env`.

import { createLogger } from '@sentinel/shared/logger';

export const logger = createLogger('ingest');
