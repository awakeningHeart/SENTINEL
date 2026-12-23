#!/usr/bin/env node
//
// tools/install/configure-env.mjs — prépare `.env` pour install.sh
// (TASKS.md 8.7, simplification de l'installation pour un public non
// technique).
//
// Isolé de `install.sh` plutôt qu'écrit en `sed`/`awk` : corriger une valeur
// existante dans `.env` sans toucher au reste du fichier est fragile en shell
// dès qu'une valeur contient elle-même un `=` — le cas de `DATABASE_URL`,
// avec son `?schema=public`. Node traite chaque ligne comme du texte, pas
// comme un motif à faire correspondre.
//
// Usage :
//   node configure-env.mjs [adresse-ou-nom-du-poste]
//
// Sans argument : `localhost`. Ne demande jamais rien à l'entrée standard —
// `install.sh` lit l'argument une fois, au démarrage, et le reste s'enchaîne
// sans intervention.
//
// **Rejouable sans risque, pour de vrai** : une valeur laissée à celle de
// `.env.example` (un `.env` neuf, ou une ligne jamais éditée depuis) est
// celle que ce script peut recalculer sans y penser à deux fois. Une valeur
// qui en diffère a été choisie par quelqu'un — la toucher sans le dire serait
// le genre de correction « pratique » qui casse un poste déjà en service à
// la prochaine installation. Testé en conditions réelles : une première
// version écrasait silencieusement `WEB_ORIGIN` d'un `.env` de développement
// déjà personnalisé — c'est cette version-ci qui l'a remplacée.
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const ENV_PATH = join(ROOT, '.env');
const EXAMPLE_PATH = join(ROOT, '.env.example');

const host = process.argv[2] ?? 'localhost';

const envIsNew = !existsSync(ENV_PATH);
if (envIsNew) {
  copyFileSync(EXAMPLE_PATH, ENV_PATH);
  console.log('  .env créé à partir de .env.example.');
} else {
  console.log('  .env existant conservé — seules les valeurs encore par défaut sont ajustées.');
}

const lines = readFileSync(ENV_PATH, 'utf8').split('\n');
const exampleLines = readFileSync(EXAMPLE_PATH, 'utf8').split('\n');

function readFrom(source, key) {
  const line = source.find((entry) => entry.startsWith(`${key}=`));
  return line === undefined ? undefined : line.slice(key.length + 1);
}

const get = (key) => readFrom(lines, key);
const getExample = (key) => readFrom(exampleLines, key);

function set(key, value) {
  const index = lines.findIndex((entry) => entry.startsWith(`${key}=`));
  const entry = `${key}=${value}`;
  if (index === -1) lines.push(entry);
  else lines[index] = entry;
}

/** Vrai si la valeur actuelle n'a jamais été personnalisée (absente, vide, ou encore celle de l'exemple). */
function isDefault(key) {
  const current = get(key);
  return current === undefined || current === '' || current === getExample(key);
}

function randomSecret(bytes) {
  return randomBytes(bytes).toString('base64url');
}

/** N'écrase jamais une valeur déjà renseignée — un secret existant ne se régénère pas. */
function ensureSecret(key, bytes, label) {
  if (!isDefault(key)) return;
  set(key, randomSecret(bytes));
  console.log(`  ${label} généré.`);
}

ensureSecret('POSTGRES_PASSWORD', 24, 'Mot de passe de base de données');
ensureSecret('JWT_SECRET', 48, 'Secret de signature des jetons');
ensureSecret('BACKUP_ENCRYPTION_KEY', 32, 'Clé de chiffrement des sauvegardes');

/** Même prudence pour les URL dérivées de l'adresse du poste. */
function ensureUrl(key, value, label) {
  if (!isDefault(key)) {
    console.log(`  ${label} déjà personnalisé (${get(key)}) — laissé tel quel.`);
    return;
  }
  set(key, value);
}

const pgUser = get('POSTGRES_USER') || 'sentinel';
const pgDb = get('POSTGRES_DB') || 'sentinel';
const pgPassword = get('POSTGRES_PASSWORD');

// `localhost`, jamais l'adresse du poste : Prisma migre et sème depuis l'hôte
// (voir l'en-tête de docker-compose.prod.yml), où `localhost` désigne bien la
// machine elle-même, contrairement à l'intérieur d'un conteneur du réseau `hq`.
ensureUrl(
  'DATABASE_URL',
  `postgresql://${pgUser}:${pgPassword}@localhost:5432/${pgDb}?schema=public`,
  'DATABASE_URL',
);

const apiTlsPort = get('API_TLS_PORT') || '8443';
const webTlsPort = get('WEB_TLS_PORT') || '443';
const webOriginPort = webTlsPort === '443' ? '' : `:${webTlsPort}`;

ensureUrl('WEB_ORIGIN', `https://${host}${webOriginPort}`, 'WEB_ORIGIN');
ensureUrl('NEXT_PUBLIC_API_URL', `https://${host}:${apiTlsPort}`, 'NEXT_PUBLIC_API_URL');
ensureUrl('NEXT_PUBLIC_SOCKET_URL', `https://${host}:${apiTlsPort}`, 'NEXT_PUBLIC_SOCKET_URL');

writeFileSync(ENV_PATH, lines.join('\n'));

console.log(`  Adresse retenue pour ce poste : ${host}`);
