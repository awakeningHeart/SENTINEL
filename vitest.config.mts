import { defineConfig } from 'vitest/config';

// Agrège les workspaces en un seul lancement : `pnpm test`.
// Pour cibler un projet : `pnpm test --project @sentinel/api`.
//
// `tools/e2e` en est exclu : il n'a pas de config Vitest propre (à la
// différence de `tools/loadtest`, `tools/simulator`), et ses `*.spec.ts`
// Playwright correspondraient sinon au motif d'inclusion par défaut de
// Vitest — `pnpm test:e2e` (Playwright) reste sa seule façon de s'exécuter.
export default defineConfig({
  test: {
    projects: ['apps/*', 'packages/*', 'tools/*', '!tools/e2e'],
  },
});
