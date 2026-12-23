// Point d'entrée `globalSetup` de Playwright (`playwright.config.ts`).
//
// Écrit la situation que le parcours va observer, une fois, avant que le
// premier test ne s'exécute — voir `fixtures/setup.ts` pour ce qui est écrit
// et pourquoi.

import { closeFixturesConnection, setupFixtures } from './fixtures/setup';
import { loadRootEnv } from './fixtures/env';

export default async function globalSetup(): Promise<void> {
  loadRootEnv();

  try {
    await setupFixtures();
  } finally {
    await closeFixturesConnection();
  }
}
