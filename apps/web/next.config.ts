import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { NextConfig } from 'next';
import { z } from 'zod';

/**
 * Le `.env` de la racine, lu ici parce que Next ne le lit pas.
 *
 * Le dépôt tient à un seul fichier d'environnement pour tout le monorepo
 * (`.env.example`) : l'API et l'ingestion le chargent par
 * `tsx --env-file=../../.env`, et Next — qui ne lit que les `.env` de **son**
 * répertoire — l'ignorait en silence. Les valeurs par défaut du schéma
 * masquaient l'écart : `NEXT_PUBLIC_API_URL` tombait juste par accident. Le
 * jour où le poste désigne une API qui n'est pas `localhost:4000`, le réglage
 * n'arriverait jamais au navigateur.
 *
 * L'environnement du processus l'emporte : une variable posée à la ligne de
 * commande ou par le conteneur doit toujours pouvoir surcharger le fichier.
 */
function loadRootEnv(): Record<string, string> {
  const values: Record<string, string> = {};

  try {
    const text = readFileSync(join(process.cwd(), '..', '..', '.env'), 'utf8');

    for (const line of text.split(/\r?\n/)) {
      const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
      if (match === null) continue;

      const [, key, raw] = match;
      if (key === undefined || raw === undefined) continue;

      // Guillemets optionnels, commentaire de fin de ligne écarté : c'est tout
      // ce qu'un fichier d'environnement de ce dépôt contient.
      values[key] = raw
        .replace(/^["']|["']$/g, '')
        .replace(/\s+#.*$/, '')
        .trim();
    }
  } catch {
    /* absent en intégration continue : les valeurs par défaut suffisent */
  }

  return values;
}

const rootEnv = loadRootEnv();

/** Valeur effective d'une variable : le processus d'abord, le fichier ensuite. */
const setting = (key: string): string | undefined => process.env[key] ?? rootEnv[key];

/**
 * Adresse du serveur de tuiles, vue depuis le **serveur** Next.
 *
 * Elle n'est pas préfixée `NEXT_PUBLIC_` et ne part donc pas dans le bundle :
 * le navigateur ne s'adresse jamais au port 8080. Il demande `/tiles/…` sur sa
 * propre origine, et c'est la réécriture ci-dessous qui achemine.
 *
 * Deux raisons, et la seconde est la vraie.
 *
 * 1. SECURITY.md §4 impose une CSP `default-src 'self'` sans exception de
 *    domaine, « les tuiles sont locales ». Localement servies ne veut pas dire
 *    de même origine : `http://localhost:8080` en est une autre, et la CSP la
 *    refuserait. Passer par /tiles rend la promesse littéralement vraie.
 * 2. En production, un proxy inverse fronte l'ensemble derrière une seule
 *    origine TLS (tâche 8.6). Le style porte alors exactement les mêmes
 *    chemins qu'en développement — un fichier statique, aucun gabarit à
 *    substituer au moment du build, rien à réécrire selon l'environnement.
 *
 * Le même raisonnement ne vaut pas pour l'API : `NEXT_PUBLIC_API_URL` reste
 * publique parce que Socket.IO ouvre une connexion depuis le navigateur, que
 * la CSP couvre par `connect-src`.
 */
const tilesUpstream = z
  .url({ protocol: /^https?$/ })
  .default('http://localhost:8080')
  .parse(setting('TILES_UPSTREAM_URL') ?? undefined);

/**
 * Origines jointes depuis le navigateur, en plus de la sienne.
 *
 * L'API et Socket.IO sont sur le port 4000 : une CSP `default-src 'self'` les
 * refuserait, puisque « même machine » ne veut pas dire « même origine ». Les
 * tuiles, elles, n'apparaissent pas ici — c'est tout l'objet de la réécriture
 * ci-dessus, qui les fait servir par cette origine (SECURITY.md §4).
 */
const apiOrigin = z
  .url({ protocol: /^https?$/ })
  .default('http://localhost:4000')
  .parse(setting('NEXT_PUBLIC_API_URL') ?? undefined);

const socketOrigin = z
  .url({ protocol: /^https?$/ })
  .default('http://localhost:4000')
  .parse(setting('NEXT_PUBLIC_SOCKET_URL') ?? undefined);

/** `http://h` → `ws://h` : Socket.IO passe en WebSocket après la négociation. */
const websocketOf = (origin: string): string => origin.replace(/^http/, 'ws');

const connectSources = [
  "'self'",
  ...new Set([apiOrigin, socketOrigin, websocketOf(apiOrigin), websocketOf(socketOrigin)]),
];

/**
 * Politique de sécurité du contenu (SECURITY.md §4, TASKS.md 8.1).
 *
 * C'est **ici** que la CSP compte. Celle que `helmet` pose sur l'API ne
 * s'applique à rien : un navigateur n'exécute pas du JSON. Celle-ci gouverne la
 * seule page où du code s'exécute.
 *
 * Deux concessions, et il faut les nommer plutôt que les laisser découvrir :
 *
 * - `'unsafe-inline'` sur les scripts. Next place son amorce dans des balises
 *   `<script>` en ligne. L'alternative est un `nonce` par réponse, ce qui
 *   impose un rendu dynamique : les dix pages, aujourd'hui statiques, seraient
 *   recalculées à chaque visite. Le bénéfice réel de la CSP est ailleurs —
 *   aucune origine extérieure, ce qui est la promesse du fonctionnement
 * hors-ligne.
 * - `blob:` sur les scripts et les *workers*. MapLibre fabrique son *worker* de
 *   tuiles à partir d'un blob ; sans cela, la carte ne s'affiche pas du tout.
 *
 * `'unsafe-eval'` n'est concédé qu'en développement, où le rechargement à chaud
 * de React l'exige. Une production qui en aurait besoin serait le signe que
 * quelque chose d'inattendu s'exécute.
 */
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' blob:${process.env.NODE_ENV === 'development' ? " 'unsafe-eval'" : ''}`,
  "worker-src 'self' blob:",
  // Tailwind et MapLibre écrivent des styles en ligne (attribut `style`), que
  // `style-src` gouverne aussi.
  "style-src 'self' 'unsafe-inline'",
  // `data:` pour les icônes engendrées à la volée (marqueurs orientés),
  // `blob:` pour les tuiles rasterisées par MapLibre.
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `connect-src ${connectSources.join(' ')}`,
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  // Le poste ne s'affiche dans aucun cadre : c'est la parade au détournement
  // de clic, et `X-Frame-Options` la répète pour les navigateurs anciens.
  "frame-ancestors 'none'",
].join('; ');

/**
 * En-têtes posés sur toutes les réponses.
 *
 * `Permissions-Policy` coupe des capacités que l'application n'utilise pas :
 * un poste de commandement n'a rien à demander à la géolocalisation du
 * navigateur — les positions viennent des terminaux, jamais de l'opérateur.
 */
const securityHeaders = [
  { key: 'Content-Security-Policy', value: csp },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'no-referrer' },
  { key: 'Permissions-Policy', value: 'geolocation=(), camera=(), microphone=(), payment=()' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
];

const nextConfig: NextConfig = {
  /*
   * Ce que le navigateur doit connaître, repassé depuis le `.env` de la racine.
   *
   * Next n'inline que les `process.env.NEXT_PUBLIC_*` présentes à la
   * compilation ; comme le fichier n'est lu que par cette configuration, c'est
   * ici qu'il faut les redonner — sans quoi le poste retomberait sur les
   * valeurs par défaut du schéma sans que rien ne le signale.
   */
  env: {
    NEXT_PUBLIC_API_URL: apiOrigin,
    NEXT_PUBLIC_SOCKET_URL: socketOrigin,
  },

  // Le poste de commandement fonctionne sans Internet :
  // aucune police, aucun script, aucune tuile ne doit venir d'une CDN.
  // Les assets sont servis par l'application elle-même.
  reactStrictMode: true,

  /*
   * Sortie autonome (TASKS.md 8.6) : `.next/standalone` embarque son propre
   * serveur Node et seulement les `node_modules` réellement importés — tracés
   * statiquement, pas la totalité de l'arborescence pnpm du monorepo.
   * `apps/web/Dockerfile` ne copie ensuite que ce dossier, `.next/static` et
   * `public/` dans l'image d'exécution, plutôt que tout le dépôt avec ses
   * dépendances de développement.
   */
  output: 'standalone',

  // Les paquets du monorepo sont consommés en TypeScript source.
  transpilePackages: ['@sentinel/shared'],

  // `Promise.resolve` plutôt qu'`async` : la signature attendue par Next rend
  // une promesse, mais il n'y a rien à attendre ici — la liste est statique.
  rewrites() {
    return Promise.resolve([
      {
        // Tuiles vectorielles (/tiles/data/…) et glyphes (/tiles/fonts/…).
        // Les sprites, eux, sont des fichiers de `public/styles` : ils ne
        // passent pas par ici.
        source: '/tiles/:path*',
        destination: `${tilesUpstream.replace(/\/$/, '')}/:path*`,
      },
    ]);
  },

  // Sur tout, y compris les tuiles réacheminées : un en-tête de sécurité qui
  // s'arrête à une partie des réponses ne protège pas la page.
  headers() {
    return Promise.resolve([{ source: '/:path*', headers: securityHeaders }]);
  },
};

export default nextConfig;
