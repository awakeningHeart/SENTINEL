#!/usr/bin/env node
/**
 * tools/tiles/make-sprite.mjs — feuille de sprites du style `sentinel-dark`.
 *
 * Le style a besoin d'une feuille de sprites (TASKS.md 6.3). Les jeux publics
 * (Maki, Temaki) se récupèrent sur une CDN et pèsent des centaines d'icônes
 * dont la carte n'affiche rien : ni l'un ni l'autre ne convient à un poste qui
 * doit fonctionner sans Internet. Cinq marques géométriques
 * suffisent, et se génèrent ici sans aucune dépendance — Node sait déjà
 * compresser (`zlib`), et un PNG n'est qu'un en-tête et des lignes compressées.
 *
 * Cinq formes, pas cinq pictogrammes : à seize pixels un pictogramme devient
 * une tache, alors qu'un cercle, une croix, un losange, un carré et un triangle
 * restent distincts. Chaque marque est doublée de son libellé dans le style ;
 * la forme classe, le texte nomme.
 *
 * La feuille est produite auprès du style, dans `apps/web/public/styles/`, et
 * non dans les données du serveur de tuiles : `tileserver-gl` n'expose de
 * sprites que rattachés à un style qu'il héberge lui-même, ce qui aurait
 * déplacé `sentinel-dark.json` hors de `apps/web/public` — l'emplacement fixé
 * par ARCHITECTURE.md §6.4. Deux kilo-octets versionnés, régénérables par ce
 * script ; les glyphes, eux, restent hors dépôt (2,1 Mo de binaires).
 *
 * Usage : node make-sprite.mjs [répertoire de sortie]
 */
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = resolve(
  process.argv[2] ?? join(HERE, '..', '..', 'apps', 'web', 'public', 'styles'),
);

/** Côté d'une icône, en pixels CSS. */
const ICON_SIZE = 16;

/** Teinte des marques : le gris-bleu clair du texte secondaire du style. */
const FILL = [0x9f, 0xb3, 0xc8];
/** Liseré sombre, repris du fond. Une marque posée sur l'eau reste lisible. */
const STROKE = [0x0b, 0x0f, 0x14];

/**
 * Distances signées en coordonnées normalisées, centrées sur (0,0), demi-côté 1.
 * Négatif à l'intérieur. Elles servent ici à deux choses : remplir la forme, et
 * en tirer un liseré en décalant simplement le seuil.
 */
const SHAPES = {
  /** Point générique. */
  'marque-cercle': (x, y) => Math.hypot(x, y) - 0.74,

  /** Santé — hôpital, clinique, pharmacie, médecin. */
  'marque-croix': (x, y) => {
    const arm = 0.24;
    const reach = 0.74;
    const horizontal = Math.max(Math.abs(x) - reach, Math.abs(y) - arm);
    const vertical = Math.max(Math.abs(x) - arm, Math.abs(y) - reach);
    return Math.min(horizontal, vertical);
  },

  /** Carburant, eau, ravitaillement. */
  'marque-losange': (x, y) => (Math.abs(x) + Math.abs(y)) * 0.7071 - 0.6,

  /** Administration — mairie, police, pompiers. */
  'marque-carre': (x, y) => Math.max(Math.abs(x), Math.abs(y)) - 0.66,

  /** Aérodrome, terrain, gare routière. */
  'marque-triangle': (x, y) => {
    // Triangle équilatéral pointe en haut : deux flancs et une base.
    // L'axe y descend (convention image), la pointe est donc le y le plus bas.
    // Les flancs sont divisés par leur norme, sinon le liseré y serait deux
    // fois plus fin que sur la base.
    const k = Math.sqrt(3);
    const sides = (k * Math.abs(x) - y - 0.78) / 2;
    const base = y - 0.45;
    return Math.max(sides, base);
  },
};

const NAMES = Object.keys(SHAPES);

/** CRC-32, table calculée à la volée : PNG en exige un par bloc. */
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** PNG RGBA 8 bits, non entrelacé, filtre 0. Le minimum que la spec autorise. */
function encodePng(width, height, rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // profondeur
  header[9] = 6; // RGBA
  // 10, 11, 12 : compression, filtre, entrelacement — tous à zéro.

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // type de filtre de la ligne
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Rend l'atlas à une densité donnée.
 *
 * Le contour est obtenu en dilatant la forme : la même distance signée sert
 * deux fois, avec deux seuils. L'anticrénelage vient d'un suréchantillonnage
 * 4×4 — une icône de seize pixels sans lissage a des marches d'escalier
 * visibles, et la carte est le seul endroit de l'interface où l'œil s'attarde.
 */
function render(pixelRatio) {
  const size = ICON_SIZE * pixelRatio;
  const width = size * NAMES.length;
  const height = size;
  const rgba = Buffer.alloc(width * height * 4);

  const SAMPLES = 4;
  // Épaisseur du liseré, exprimée dans l'espace normalisé de la forme.
  const stroke = 0.18;

  NAMES.forEach((name, index) => {
    const shape = SHAPES[name];
    const originX = index * size;

    for (let py = 0; py < size; py += 1) {
      for (let px = 0; px < size; px += 1) {
        let fill = 0;
        let outline = 0;

        for (let sy = 0; sy < SAMPLES; sy += 1) {
          for (let sx = 0; sx < SAMPLES; sx += 1) {
            // Centre du sous-échantillon, ramené dans [-1, 1].
            const nx = ((px + (sx + 0.5) / SAMPLES) / size) * 2 - 1;
            const ny = ((py + (sy + 0.5) / SAMPLES) / size) * 2 - 1;
            const d = shape(nx, ny);
            if (d <= 0) fill += 1;
            if (d <= stroke) outline += 1;
          }
        }

        const total = SAMPLES * SAMPLES;
        const fillAlpha = fill / total;
        const outlineAlpha = outline / total;
        if (outlineAlpha === 0) continue;

        // Remplissage par-dessus liseré, composition « source over ».
        const alpha = outlineAlpha;
        const r = FILL[0] * fillAlpha + STROKE[0] * (1 - fillAlpha);
        const g = FILL[1] * fillAlpha + STROKE[1] * (1 - fillAlpha);
        const b = FILL[2] * fillAlpha + STROKE[2] * (1 - fillAlpha);

        const offset = (py * width + originX + px) * 4;
        rgba[offset] = Math.round(r);
        rgba[offset + 1] = Math.round(g);
        rgba[offset + 2] = Math.round(b);
        rgba[offset + 3] = Math.round(alpha * 255);
      }
    }
  });

  const index = Object.fromEntries(
    NAMES.map((name, i) => [name, { x: i * size, y: 0, width: size, height: size, pixelRatio }]),
  );

  return { png: encodePng(width, height, rgba), index };
}

mkdirSync(OUT_DIR, { recursive: true });

for (const pixelRatio of [1, 2]) {
  const suffix = pixelRatio === 1 ? '' : `@${pixelRatio}x`;
  const { png, index } = render(pixelRatio);
  writeFileSync(join(OUT_DIR, `sprite${suffix}.png`), png);
  writeFileSync(join(OUT_DIR, `sprite${suffix}.json`), `${JSON.stringify(index, null, 2)}\n`);
  console.log(`✓ sprite${suffix}.png  (${NAMES.length} marques, ${png.length} octets)`);
}

console.log(`  → ${OUT_DIR}`);
