import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Test d'acceptation hors-ligne (TASKS.md 6.5).
 *
 * Le critère de sortie de la phase est « réseau coupé, application pleinement
 * fonctionnelle ». Couper une carte réseau n'est pas à la portée d'une suite
 * de tests, et l'interface n'existe pas encore (phase 7) ; ce qui est
 * vérifiable ici, et qui est la seule cause possible d'un échec, c'est qu'un
 * fichier servi au navigateur pointe hors de la machine.
 *
 * Le contrôle porte donc sur les artefacts d'**exécution** — style, sprites,
 * configuration du serveur de tuiles. Les scripts de construction, eux,
 * téléchargent évidemment : c'est leur objet, et ils tournent une fois, avant
 * le déploiement.
 *
 * La vérification en conditions réelles est `pnpm tiles:verify`, à jouer la
 * machine débranchée ; la course est consignée dans TASKS.md.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const TILES_DIR = resolve(HERE, '..');
const ROOT = resolve(TILES_DIR, '..', '..');

const STYLE_PATH = join(ROOT, 'apps', 'web', 'public', 'styles', 'sentinel-dark.json');
const SPRITE_DIR = join(ROOT, 'apps', 'web', 'public', 'styles');
const CONFIG_PATH = join(TILES_DIR, 'config', 'tileserver.json');

/**
 * Vues structurelles, réduites à ce que ce fichier interroge.
 *
 * Décrire un style MapLibre au complet reviendrait à réécrire
 * `@maplibre/maplibre-gl-style-spec`, qui n'est pas une dépendance du projet
 * — et `any` ferait taire le typage là où ces tests cherchent
 * précisément des champs précis.
 */
interface StyleSource {
  type?: string;
  tiles?: string[];
  url?: string;
  minzoom?: number;
  maxzoom?: number;
  attribution?: string;
}

interface StyleLayer {
  id: string;
  type: string;
  source?: string;
  'source-layer'?: string;
  layout?: Record<string, unknown>;
}

interface Style {
  center: [number, number];
  glyphs: string;
  sprite: string;
  sources: Record<string, StyleSource>;
  layers: StyleLayer[];
}

interface SpriteBox {
  x: number;
  y: number;
  width: number;
  height: number;
  pixelRatio: number;
}

interface TileserverConfig {
  options: {
    paths: Record<string, string>;
    serveAllFonts?: boolean;
  };
  styles?: unknown;
  data: Record<string, { mbtiles: string }>;
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

const style = readJson<Style>(STYLE_PATH);
const config = readJson<TileserverConfig>(CONFIG_PATH);
const spriteIndex = (suffix: string) =>
  readJson<Record<string, SpriteBox>>(join(SPRITE_DIR, `sprite${suffix}.json`));

/** Toutes les chaînes du document, quelle que soit leur profondeur. */
function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const item of value) collectStrings(item, out);
  else if (value && typeof value === 'object')
    for (const [key, item] of Object.entries(value)) {
      out.push(key);
      collectStrings(item, out);
    }
  return out;
}

/**
 * Une URL absolue, sous toutes les formes qui feraient sortir une requête de
 * la machine : schéma explicite, ou protocole hérité (`//example.org/…`).
 */
const EXTERNAL_URL = /(?:[a-z][a-z0-9+.-]*:)?\/\/[a-z0-9]/i;

describe('aucune sortie de la machine', () => {
  it('le style ne référence aucune URL absolue', () => {
    expect(collectStrings(style).filter((s) => EXTERNAL_URL.test(s))).toEqual([]);
  });

  it('les index de sprites ne référencent aucune URL absolue', () => {
    for (const suffix of ['', '@2x']) {
      expect(collectStrings(spriteIndex(suffix)).filter((s) => EXTERNAL_URL.test(s))).toEqual([]);
    }
  });

  it('la configuration du serveur de tuiles ne référence aucune URL absolue', () => {
    expect(collectStrings(config).filter((s) => EXTERNAL_URL.test(s))).toEqual([]);
  });

  it('tuiles, glyphes et sprites sont demandés sur la propre origine du poste', () => {
    // Chemins absolus depuis la racine : le navigateur les résout sur son
    // origine, ce que `next.config.ts` réachemine pour /tiles.
    expect(style.glyphs).toMatch(/^\/tiles\//);
    expect(style.sprite).toMatch(/^\/styles\//);

    for (const source of Object.values(style.sources)) {
      for (const url of source.tiles ?? []) expect(url).toMatch(/^\/tiles\//);
      // Une source décrite par `url` irait chercher un TileJSON, dont
      // tileserver-gl construit les adresses à partir de l'en-tête `Host`.
      expect(source.url).toBeUndefined();
    }
  });

  it('la réécriture /tiles est en place côté Next', () => {
    const nextConfig = readFileSync(join(ROOT, 'apps', 'web', 'next.config.ts'), 'utf8');

    expect(nextConfig).toContain("source: '/tiles/:path*'");
    expect(nextConfig).toContain('TILES_UPSTREAM_URL');
    // Sans préfixe NEXT_PUBLIC_ : l'adresse du serveur de tuiles n'a rien à
    // faire dans le bundle du navigateur, qui ne s'y adresse jamais.
    expect(nextConfig).not.toContain('NEXT_PUBLIC_TILES_URL');
  });
});

describe('le style tient debout tout seul', () => {
  it('déclare la source vectorielle en zoom 0 à 14', () => {
    // La couche relief de la tâche 6.4 en ajoute une seconde quand elle est
    // installée ; l'assertion porte donc sur le fond, pas sur le décompte.
    const source = style.sources.sentinel;

    expect(source?.type).toBe('vector');
    expect(source?.minzoom).toBe(0);
    expect(source?.maxzoom).toBe(14);
  });

  it('crédite OpenStreetMap et OpenMapTiles', () => {
    // Exigence de licence des tuiles produites par planetiler avec le schéma
    // OpenMapTiles, rappelée à chaque fin de construction.
    expect(style.sources.sentinel?.attribution).toContain('OpenMapTiles');
    expect(style.sources.sentinel?.attribution).toContain('OpenStreetMap');
  });

  it('rattache chaque couche de données à une source déclarée', () => {
    for (const layer of style.layers) {
      if (layer.type === 'background') continue;

      const { source } = layer;
      expect(source, `couche ${layer.id}`).toBeTypeOf('string');
      if (source === undefined) continue;

      expect(Object.keys(style.sources), `couche ${layer.id}`).toContain(source);

      // `source-layer` désigne une couche **à l'intérieur** d'une tuile
      // vectorielle : une source raster — le relief — n'en a pas, et lui en
      // réclamer une reviendrait à exiger d'une image qu'elle ait des tables.
      if (style.sources[source]?.type === 'vector') {
        expect(layer['source-layer'], `couche ${layer.id}`).toBeTypeOf('string');
      }
    }
  });

  it('ne fait venir aucune source d’ailleurs que /tiles', () => {
    // Le relief est une seconde source depuis qu'il ombre la carte. Il est
    // servi par le même serveur local, sur la même origine — c'est ce que
    // vérifie ce cas, et c'est la seule chose qui compte hors ligne.
    for (const [id, source] of Object.entries(style.sources)) {
      for (const url of source.tiles ?? []) {
        expect(url, `source ${id}`).toMatch(/^\/tiles\//);
      }
    }
  });

  it('ne nomme aucun identifiant de couche deux fois', () => {
    const ids = style.layers.map((layer) => layer.id);

    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('sprites', () => {
  /** Largeur et hauteur d'un PNG : bloc IHDR, immédiatement après la signature. */
  function pngSize(file: string): { width: number; height: number } {
    const buffer = readFileSync(file);
    expect(buffer.subarray(1, 4).toString('ascii')).toBe('PNG');
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }

  it('livre les deux densités, image et index', () => {
    for (const file of ['sprite.json', 'sprite.png', 'sprite@2x.json', 'sprite@2x.png']) {
      expect(existsSync(join(SPRITE_DIR, file)), file).toBe(true);
    }
  });

  it('décrit les mêmes marques aux deux densités', () => {
    const one = spriteIndex('');
    const two = spriteIndex('@2x');

    expect(Object.keys(two).sort()).toEqual(Object.keys(one).sort());
    for (const [name, box] of Object.entries(one)) {
      expect(two[name]?.width, name).toBe(box.width * 2);
      expect(two[name]?.pixelRatio, name).toBe(2);
    }
  });

  it('tient chaque marque dans les bornes de son atlas', () => {
    for (const suffix of ['', '@2x']) {
      const index = spriteIndex(suffix);
      const { width, height } = pngSize(join(SPRITE_DIR, `sprite${suffix}.png`));

      for (const [name, box] of Object.entries(index)) {
        expect(box.x + box.width, `${name}${suffix}`).toBeLessThanOrEqual(width);
        expect(box.y + box.height, `${name}${suffix}`).toBeLessThanOrEqual(height);
      }
    }
  });

  it('ne demande au style que des marques qui existent', () => {
    const available = Object.keys(spriteIndex(''));

    // `icon-image` est soit un littéral, soit une expression `match` dont les
    // noms d'icônes sont les chaînes commençant par « marque- ».
    const referenced = style.layers
      .flatMap((layer) => collectStrings(layer.layout?.['icon-image'] ?? []))
      .filter((name) => name.startsWith('marque-'));

    expect(referenced.length).toBeGreaterThan(0);
    for (const name of referenced) expect(available).toContain(name);
  });
});

describe('glyphes', () => {
  /**
   * Une seule famille est disponible hors ligne, celle qu'`assets.sh` extrait
   * de l'image tileserver-gl. Un style qui demanderait « Noto Sans Bold »
   * afficherait des libellés vides, sans autre signal qu'un 404 dans la
   * console du navigateur — le genre de panne qui se découvre en démonstration.
   */
  const AVAILABLE = ['Noto Sans Regular'];

  it('ne demande que des familles réellement livrées', () => {
    const requested = new Set(
      style.layers.flatMap((layer) => collectStrings(layer.layout?.['text-font'] ?? [])),
    );

    expect(requested.size).toBeGreaterThan(0);
    for (const family of requested) expect(AVAILABLE).toContain(family);
  });

  it.runIf(existsSync(join(TILES_DIR, 'data', 'fonts')))(
    'a bien les plages de glyphes sur le disque',
    () => {
      const family = join(TILES_DIR, 'data', 'fonts', AVAILABLE[0]!);

      expect(existsSync(family)).toBe(true);
      // Les plages couvrent l'ensemble des points de code, 256 par 256.
      expect(readdirSync(family).filter((f) => f.endsWith('.pbf')).length).toBe(256);
    },
  );
});

describe('serveur de tuiles', () => {
  it('sert les polices alors qu’aucun style ne les réclame', () => {
    // tileserver-gl ne sert que les polices citées par les styles qu'il
    // héberge. Il n'en héberge aucun — le style est un fichier du frontend —,
    // donc sans ce drapeau il ne servirait aucun glyphe.
    expect(config.options.serveAllFonts).toBe(true);
    expect(config.styles).toBeUndefined();
  });

  it('lit ses données à la racine du volume monté', () => {
    expect(config.options.paths.root).toBe('/data');
    expect(config.options.paths.fonts).toBe('fonts');
    expect(config.data.sentinel?.mbtiles).toBe('sentinel.mbtiles');
  });

  it('ne déclare que des archives dont la chaîne sait dire la recette', () => {
    /*
     * tileserver-gl refuse de démarrer si une archive déclarée manque : il
     * boucle en répétant « Not valid input file », sans nommer le fichier ni
     * la commande qui le produit. La configuration a longtemps été tenue au
     * strict minimum pour cette raison ; depuis que le relief fait partie du
     * fond de carte, c'est `preflight.mjs` qui porte la garantie — il refuse
     * le démarrage en nommant l'archive et sa commande.
     *
     * Ce cas vérifie que les deux restent d'accord : toute archive qu'on
     * déclare ici doit avoir sa recette là-bas, faute de quoi le message
     * d'erreur redeviendrait « débrouillez-vous ».
     */
    const preflight = readFileSync(join(TILES_DIR, 'preflight.mjs'), 'utf8');

    for (const entry of Object.values(config.data)) {
      expect(preflight, `archive ${entry.mbtiles}`).toContain(`'${entry.mbtiles}'`);
    }
  });

  it('est déclaré dans docker compose, épinglé et fermé sur la boucle locale', () => {
    const compose = readFileSync(join(ROOT, 'docker-compose.yml'), 'utf8');

    // Version figée (SECURITY.md §7) : jamais `:latest`.
    expect(compose).toMatch(/image: maptiler\/tileserver-gl:v\d+\.\d+\.\d+/);
    expect(compose).toContain("- '127.0.0.1:${TILES_PORT:-8080}:8080'");
    // Un serveur de fond de carte n'a rien à écrire.
    expect(compose).toContain('./tools/tiles/data:/data:ro');
  });
});

describe('construction', () => {
  const build = readFileSync(join(TILES_DIR, 'build.sh'), 'utf8');

  it('produit par défaut les zooms 0 à 14', () => {
    expect(build).toContain('MIN_ZOOM=0');
    expect(build).toContain('MAX_ZOOM=14');
  });

  it('épingle les images de la chaîne', () => {
    const assets = readFileSync(join(TILES_DIR, 'assets.sh'), 'utf8');
    const terrain = readFileSync(join(TILES_DIR, 'build-terrain.sh'), 'utf8');

    expect(build).toMatch(/PLANETILER_IMAGE="[^"]+:\d+\.\d+\.\d+"/);
    expect(assets).toMatch(/TILESERVER_IMAGE="[^"]+:v\d+\.\d+\.\d+"/);
    expect(terrain).toMatch(/GDAL_IMAGE="[^"]+-\d+\.\d+\.\d+"/);
  });

  it('garde les données cartographiques hors du dépôt', () => {
    const ignore = readFileSync(join(TILES_DIR, 'data', '.gitignore'), 'utf8');

    expect(ignore).toContain('*');
    expect(ignore).toContain('!.gitignore');
  });
});
