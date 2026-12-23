// Identifiants stables du parcours de bout en bout (TASKS.md 8.5).
//
// Naturels, pas aléatoires : contrairement aux tests d'intégration
// (`*.db.test.ts`, suffixés d'un `RUN` pour tourner en parallèle sans se
// gêner), ce parcours est unique et séquentiel — un seul navigateur, une
// seule connexion à la fois. Des identifiants fixes permettent de relancer la
// suite pendant le développement sans accumuler de comptes ou de véhicules
// « E2E-02 », « E2E-03 » : `fixtures/setup.ts` les recrée à l'identique à
// chaque exécution (`upsert`, comme `packages/db/prisma/seed.ts`).

export const E2E_UNIT_CODE = 'E2E-CMD';
export const E2E_USERNAME = 'e2e.operateur';
/** Compte de test uniquement — jamais un compte qu'un opérateur réel ouvre. */
export const E2E_PASSWORD = 'CorrectHorseBatteryStaple-E2E-2026';
export const E2E_CALL_SIGN = 'E2E-01';
export const E2E_DEVICE_SERIAL = 'E2E-SERIAL-01';
export const E2E_DEVICE_KEY_PREFIX = 'E2ETEST1';
