# Tests de bout en bout (Playwright)

TASKS.md 8.5 : connexion → carte → alerte → acquittement → historique → export.

## Prérequis

```bash
pnpm db:up && pnpm db:deploy && pnpm dev
```

Ce paquet ne monte ni la base, ni l'API, ni le frontend — il les pilote de
l'extérieur, comme `tools/loadtest` mesure un système déjà démarré plutôt que
d'en démarrer un à sa place (voir `playwright.config.ts` pour le détail de ce
choix).

Premier lancement seulement, les navigateurs Playwright :

```bash
pnpm --filter @sentinel/e2e exec playwright install chromium
```

## Lancer le parcours

```bash
pnpm test:e2e
```

## Ce qui est vérifié

Un seul test, en étapes (`tests/fleet-command.spec.ts`) : le **parcours**
complet d'un opérateur, pas six écrans pris isolément.

`global-setup.ts` écrit d'abord une situation reproductible directement en
base (`fixtures/setup.ts`) — un compte de test, un véhicule en ligne, une
demi-heure de trace, une alerte active — idempotente : chaque exécution la
retrouve à l'identique, elle ne s'empile pas sur celle de la veille.

## Une chose à savoir en la relisant

Un premier clic sur un lien de navigation juste après l'arrivée sur `/map`
peut se perdre pendant que la page se stabilise (la carte MapLibre monte son
rendu WebGL au même instant) ; un second clic sur le même lien aboutit
toujours. Constaté à la main, hors Playwright, avant d'écrire
`navigateVia()` — ce n'est donc pas une question de sélecteur.
