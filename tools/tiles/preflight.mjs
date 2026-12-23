#!/usr/bin/env node
//
// tools/tiles/preflight.mjs — contrôle avant démarrage du serveur de tuiles.
//
// `tileserver-gl` refuse de démarrer si une archive déclarée dans sa
// configuration n'est pas là : il boucle en répétant « Not valid input file »,
// sans dire laquelle manque ni comment la produire. Le conteneur redémarre
// toutes les secondes, le fond de carte disparaît, et le message est le même
// qu'une archive corrompue.
//
// Ce contrôle rend la panne lisible **avant** qu'elle n'arrive : il lit la
// configuration, vérifie que chaque archive existe, et nomme la commande qui
// produit celle qui manque. C'est ce qui permet de déclarer une couche
// optionnelle — le relief — sans qu'un dépôt fraîchement cloné se retrouve
// avec un serveur de tuiles en boucle de redémarrage.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const CONFIG = join(HERE, 'config', 'tileserver.json');
const DATA = join(HERE, 'data');

/** Ce qui produit chaque archive, pour que le message dise quoi faire. */
const RECIPES = {
  'sentinel.mbtiles': 'pnpm tiles:build',
  'relief.mbtiles': 'pnpm tiles:terrain -- --bbox=<ouest,sud,est,nord>',
  'courbes.mbtiles': 'pnpm tiles:contours -- --bbox=<ouest,sud,est,nord>',
};

function fail(lines) {
  console.error(`\n${lines.join('\n')}\n`);
  process.exit(1);
}

if (!existsSync(CONFIG)) {
  fail([`Configuration introuvable : ${CONFIG}`]);
}

const config = JSON.parse(readFileSync(CONFIG, 'utf8'));
const declared = Object.entries(config.data ?? {});

if (declared.length === 0) {
  fail(['La configuration ne déclare aucune archive : le serveur ne servirait rien.']);
}

const missing = declared
  .map(([id, entry]) => ({ id, file: entry.mbtiles }))
  .filter((archive) => !existsSync(join(DATA, archive.file)));

if (missing.length > 0) {
  fail([
    `Le serveur de tuiles refuserait de démarrer : ${missing.length} archive(s) déclarée(s) manquent.`,
    '',
    ...missing.flatMap((archive) => [
      `  • ${archive.file} (couche « ${archive.id} »)`,
      `    ${RECIPES[archive.file] ?? 'produire l’archive, ou retirer la couche de config/tileserver.json'}`,
    ]),
    '',
    'Une couche facultative se retire proprement :',
    '  bash tools/tiles/build-terrain.sh --remove',
  ]);
}

// Les glyphes ne font pas tomber le serveur, mais leur absence vide tous les
// libellés de la carte — une panne qu'on met un moment à attribuer.
const fonts = join(DATA, 'fonts');
if (!existsSync(fonts) || !statSync(fonts).isDirectory()) {
  fail([
    'Les glyphes manquent (data/fonts) : les libellés de la carte seraient vides.',
    '',
    '  pnpm tiles:assets',
  ]);
}

const total = declared
  .map(([, entry]) => statSync(join(DATA, entry.mbtiles)).size)
  .reduce((sum, size) => sum + size, 0);

console.log(
  `✓ ${declared.length} archive(s) — ${(total / 1024 / 1024).toFixed(1)} Mo — ` +
    `${declared.map(([id]) => id).join(', ')}`,
);
