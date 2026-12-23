import { defineConfig } from 'vitest/config';

// Tests d'intégration : ils parlent à un vrai PostgreSQL (`pnpm test:db`).
//
// Séparés de `pnpm test`, qui doit rester exécutable sur un dépôt fraîchement
// cloné, sans Docker. Un test sauté en silence parce que la base manque serait
// pire que pas de test du tout : il donnerait l'illusion d'une couverture.
export default defineConfig({
  test: {
    name: 'intégration',
    environment: 'node',
    include: ['apps/*/tests/**/*.db.test.ts', 'packages/*/tests/**/*.db.test.ts'],
    globalSetup: ['apps/ingest/tests/db-setup.ts'],
    // Une base partagée : deux fichiers en parallèle se marcheraient dessus.
    fileParallelism: false,
    // Le premier hachage argon2id d'un fichier charge le module natif.
    testTimeout: 20_000,
  },
});
