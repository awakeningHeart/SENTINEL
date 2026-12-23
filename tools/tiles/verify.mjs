#!/usr/bin/env node
/**
 * tools/tiles/verify.mjs — contrôle du fond de carte en conditions réelles
 * (TASKS.md 6.5).
 *
 * `tests/offline.test.ts` démontre qu'aucun fichier ne pointe hors de la
 * machine. C'est nécessaire et insuffisant : un style irréprochable devant un
 * serveur qui ne sert pas la bonne plage de glyphes donne une carte muette.
 * Ce script demande donc, une par une, chacune des ressources que le style
 * réclamera au navigateur, et vérifie qu'elles arrivent.
 *
 * **À jouer la machine débranchée.** C'est tout l'intérêt : si une seule
 * ressource venait d'Internet, elle échouerait ici et nulle part ailleurs.
 *
 *   docker compose up -d tileserver
 *   # couper le réseau
 *   pnpm tiles:verify
 *
 * Les sprites ne passent pas par le serveur de tuiles — ils sont servis par le
 * frontend depuis `public/styles` — et sont donc contrôlés sur le disque.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const STYLE_PATH = join(ROOT, 'apps', 'web', 'public', 'styles', 'sentinel-dark.json');

/**
 * Base du serveur de tuiles. Le style, lui, demande `/tiles/…` sur l'origine
 * du frontend ; ce script court-circuite la réécriture de Next pour pouvoir
 * tourner sans que le frontend soit démarré.
 */
const TILES = (process.env.TILES_UPSTREAM_URL ?? 'http://127.0.0.1:8080').replace(/\/$/, '');

const style = JSON.parse(readFileSync(STYLE_PATH, 'utf8'));

let failures = 0;

function report(ok, label, detail = '') {
  if (!ok) failures += 1;
  console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? `  ${detail}` : ''}`);
}

/** Traduit un chemin du style (/tiles/…) en adresse du serveur de tuiles. */
function upstream(path) {
  return TILES + path.replace(/^\/tiles/, '');
}

async function get(url) {
  try {
    const response = await fetch(url);
    // Le corps est lu pour connaître la taille : un 200 vide serait un échec
    // silencieux, et c'est précisément ce que ce script cherche.
    const body = await response.arrayBuffer();
    return { status: response.status, size: body.byteLength };
  } catch (error) {
    return { status: 0, size: 0, error: String(error.cause?.code ?? error.message) };
  }
}

/** Coordonnées de la tuile contenant un point, à un zoom donné. */
function tileOf(lon, lat, z) {
  const n = 2 ** z;
  const rad = (lat * Math.PI) / 180;
  return {
    x: Math.floor(((lon + 180) / 360) * n),
    y: Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n),
  };
}

async function main() {
  console.log(`Serveur de tuiles : ${TILES}\n`);

  console.log('Service');
  const health = await get(`${TILES}/health`);
  report(health.status === 200, 'santé du serveur', health.error ?? `HTTP ${health.status}`);

  if (health.status !== 200) {
    console.log('\nLe serveur ne répond pas. `docker compose up -d tileserver`.');
    return;
  }

  console.log('\nTuiles vectorielles');
  for (const [name, source] of Object.entries(style.sources)) {
    const template = source.tiles?.[0];
    if (!template) continue;

    // Le centre déclaré par le style est ce que l'opérateur verra en premier :
    // c'est là que l'absence de tuiles se remarquerait.
    const [lon, lat] = style.center;
    const min = source.minzoom ?? 0;
    const max = source.maxzoom ?? 14;

    for (const z of [...new Set([min, Math.floor((min + max) / 2), max])]) {
      const { x, y } = tileOf(lon, lat, z);
      const url = upstream(template.replace('{z}', z).replace('{x}', x).replace('{y}', y));
      const result = await get(url);
      report(
        result.status === 200 && result.size > 0,
        `${name} z${z} (${x}/${y})`,
        result.error ?? `HTTP ${result.status}, ${result.size} o`,
      );
    }
  }

  console.log('\nGlyphes');
  const families = new Set();
  const walk = (value) => {
    if (typeof value === 'string') families.add(value);
    else if (Array.isArray(value)) value.forEach(walk);
  };
  for (const layer of style.layers) walk(layer.layout?.['text-font']);

  // Latin de base et supplément : de quoi écrire les libellés du fond de
  // carte. Une plage manquante ne vide pas la carte, elle vide un alphabet.
  for (const family of families) {
    for (const range of ['0-255', '256-511']) {
      const url = upstream(
        style.glyphs.replace('{fontstack}', encodeURIComponent(family)).replace('{range}', range),
      );
      const result = await get(url);
      report(
        result.status === 200 && result.size > 0,
        `${family} ${range}`,
        result.error ?? `HTTP ${result.status}, ${result.size} o`,
      );
    }
  }

  console.log('\nSprites (servis par le frontend, contrôlés sur le disque)');
  for (const suffix of ['', '@2x']) {
    for (const extension of ['json', 'png']) {
      const file = join(ROOT, 'apps', 'web', 'public', `${style.sprite}${suffix}.${extension}`);
      report(existsSync(file), `sprite${suffix}.${extension}`);
    }
  }
}

await main();

console.log(
  failures === 0
    ? '\nTout répond. Si le réseau était coupé, la carte est bien autonome.'
    : `\n${failures} ressource(s) manquante(s).`,
);

// `process.exit()` couperait pendant que les connexions de `fetch` se
// referment — libuv le signale par une assertion sur Windows. Le code de
// sortie est posé, Node s'arrête de lui-même une fois les sockets closes.
process.exitCode = failures === 0 ? 0 : 1;
