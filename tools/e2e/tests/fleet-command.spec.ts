// Parcours de bout en bout (TASKS.md 8.5) : connexion → carte → alerte →
// acquittement → historique → export.
//
// Un seul test, en étapes (`test.step`), pas six tests indépendants : c'est
// le **parcours** que la tâche demande de prouver, pas chaque écran pris à
// part — et un opérateur qui acquitte une alerte l'a d'abord vue sur la
// carte, dans cet ordre. Les fixtures (`fixtures/setup.ts`, chargées par
// `globalSetup`) posent exactement la situation que chaque étape s'attend à
// trouver : un véhicule en ligne, une alerte active, une demi-heure de trace.
//
// Prérequis : voir l'en-tête de `playwright.config.ts`.

import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

import { E2E_CALL_SIGN, E2E_PASSWORD, E2E_USERNAME } from '../fixtures/constants';

/**
 * Clique un lien de la barre de navigation, en réessayant une fois si l'URL
 * ne bouge pas.
 *
 * Constaté à la main (extension Chrome, hors Playwright) : un premier clic
 * juste après l'arrivée sur `/map` peut se perdre pendant que la page se
 * stabilise — la carte MapLibre monte son rendu WebGL au même instant. Un
 * second clic sur le même lien aboutit toujours ; ce n'est donc pas une
 * question de sélecteur, mais de moment.
 */
async function navigateVia(page: Page, linkName: string, urlPattern: RegExp): Promise<void> {
  const link = page.getByRole('link', { name: linkName });

  for (let attempt = 0; attempt < 3; attempt++) {
    await link.click();

    try {
      await page.waitForURL(urlPattern, { timeout: 2_000 });
      return;
    } catch {
      // Nouvelle tentative.
    }
  }

  await expect(page).toHaveURL(urlPattern);
}

test('connexion, carte, alerte, acquittement, historique, export', async ({ page }) => {
  await test.step('connexion', async () => {
    await page.goto('/login');

    await page.getByLabel('Nom de connexion').fill(E2E_USERNAME);
    await page.getByLabel('Mot de passe').fill(E2E_PASSWORD);
    await page.getByRole('button', { name: 'Se connecter' }).click();

    // La destination exacte dépend du rôle (`lib/nav.ts`) ; ce qui compte ici
    // est que la connexion a abouti — l'écran de connexion a été quitté.
    await expect(page).not.toHaveURL(/\/login/);
    await expect(page.getByRole('navigation', { name: 'Navigation principale' })).toBeVisible();
  });

  await test.step('carte', async () => {
    await navigateVia(page, 'CARTE OPÉRATIONNELLE', /\/map/);

    // Le véhicule de la fixture, en ligne, doit figurer dans le panneau
    // flotte — la preuve que la carte lit bien l'instantané du serveur.
    await expect(page.getByText(E2E_CALL_SIGN).first()).toBeVisible();
  });

  await test.step('alerte', async () => {
    await navigateVia(page, 'ALERTES', /\/alerts/);

    // `.last()` : « Batterie faible » nomme aussi le bouton de filtre par
    // type, au-dessus de la liste — la ligne d'alerte elle-même vient après.
    await expect(page.getByText('Batterie faible').last()).toBeVisible();
    // Même raison : « À traiter » nomme aussi le bouton de filtre par statut.
    await expect(page.getByText('À traiter').last()).toBeVisible();
  });

  await test.step('acquittement', async () => {
    await page.getByRole('button', { name: 'Acquitter' }).click();

    // Le bouton disparaît avec l'état qui le faisait apparaître
    // (`alert.status === 'ACTIVE'`) ; le nouveau statut prend sa place.
    await expect(page.getByRole('button', { name: 'Acquitter' })).toHaveCount(0);
    await expect(page.getByText('Acquittée')).toBeVisible();
  });

  await test.step('historique', async () => {
    await navigateVia(page, 'HISTORIQUE', /\/history/);

    await page.getByLabel('Véhicule').selectOption({ label: E2E_CALL_SIGN });
    await page.getByRole('button', { name: 'Charger la trace' }).click();

    // Les statistiques serveur (distance, vitesses) de la trace de la
    // fixture — la preuve que la fenêtre choisie a bien été lue en base.
    await expect(page.getByText('Statistiques')).toBeVisible();
    await expect(page.getByText(/km\/h/).first()).toBeVisible();
  });

  await test.step('export', async () => {
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: /GeoJSON/ }).click(),
    ]);

    expect(download.suggestedFilename()).toMatch(/\.geojson$/);
  });
});
