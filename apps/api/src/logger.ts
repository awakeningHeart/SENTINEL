// Instance unique du service (TASKS.md 8.2). Toute la source importe celle-ci
// plutôt que d'appeler `createLogger` elle-même — sans quoi chaque module
// journalisant y lirait un niveau ou un nom de service potentiellement
// différent.
//
// Ne dépend pas de `./env` : ce module est importé par la quasi-totalité de
// la source, jusque dans ce que les tests unitaires exercent sans base ni
// secret, et `env.ts` exige les deux au complet pour valider `LOG_LEVEL`. Le
// niveau se lit seul (voir `@sentinel/shared/logger`) ; il reste validé au
// démarrage par le schéma Zod, dans `index.ts`.

import { createLogger } from '@sentinel/shared/logger';

export const logger = createLogger('api');
