import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: '@sentinel/ingest',
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Les `*.db.test.ts` exigent PostgreSQL : ils relèvent de `pnpm test:db`,
    // pas de la suite unitaire, qui doit rester exécutable sur un dépôt
    // fraîchement cloné.
    exclude: ['tests/**/*.db.test.ts'],
  },
});
