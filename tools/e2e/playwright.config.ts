// Configuration Playwright (TASKS.md 8.5).
//
// **Prérequis, comme `pnpm test:db` avant lui** (voir
// `apps/api/tests/positions.db.test.ts`) : ce paquet ne monte ni la base, ni
// l'API, ni le frontend — il les pilote de l'extérieur, exactement comme
// `tools/loadtest` mesure un système déjà démarré plutôt que d'en démarrer un
// à sa place.
//
//   pnpm db:up && pnpm db:deploy && pnpm dev
//   pnpm test:e2e          # dans un second terminal
//
// Pourquoi ne pas orchestrer ces trois services depuis `webServer` : Postgres
// a besoin d'un volume Docker déjà en place et de migrations appliquées,
// l'API et le frontend ont besoin du même `.env` que le développement — les
// enchaîner ici referait, en moins visible, ce que `pnpm dev` fait déjà. Le
// prix est nommé plutôt que caché : sans ces trois services, `globalSetup`
// échoue tout de suite sur une erreur de connexion, pas sur un test qui
// languit face à un écran qui ne charge jamais.

import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  globalSetup: './global-setup.ts',

  // Un seul parcours, séquentiel : rien à paralléliser, et un deuxième
  // travailleur ne ferait que dupliquer l'attente du premier.
  fullyParallel: false,
  workers: 1,
  retries: 0,

  timeout: 30_000,
  reporter: [['list']],

  use: {
    baseURL: process.env['E2E_BASE_URL'] ?? 'http://localhost:3000',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },

  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
