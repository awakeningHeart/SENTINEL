#!/usr/bin/env bash
#
# tools/install/install.sh — installation guidée du poste de commandement
# (TASKS.md 8.7).
#
# docs/INSTALLATION.md détaille chaque étape et pourquoi elle existe ; ce
# script les enchaîne dans l'ordre, avec les valeurs qui conviennent à un
# poste isolé (autonome, sans autre saisie que l'adresse du poste). Il ne
# remplace pas le guide — il évite d'avoir à le suivre à la main, secret par
# secret, commande par commande, ce qui suppose une aisance avec un terminal
# que ce projet ne doit pas exiger de qui installera réellement un poste.
#
# Usage :
#   ./tools/install/install.sh                        # poste local (évaluation)
#   ./tools/install/install.sh 192.168.1.10            # poste joint par adresse
#   ./tools/install/install.sh poste.exemple.local     # poste joint par nom
#
# Rejouable sans risque : chaque étape vérifie d'abord ce qui existe déjà
# (`.env`, certificats, fond de carte, dépendances) et ne refait que ce qui
# manque.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
cd "${ROOT_DIR}"

HOST="${1:-localhost}"
COMPOSE=(docker compose -f docker-compose.yml -f docker-compose.prod.yml)

step() { echo; echo "==> $*"; }
die() {
  echo
  echo "✗ $*" >&2
  exit 1
}

# --- 1. Ce dont ce script a besoin sur la machine -------------------------
step "Vérification des outils nécessaires"

command -v docker >/dev/null 2>&1 ||
  die "Docker n'est pas installé. Voir https://docs.docker.com/get-docker/, puis relancez ce script."
docker compose version >/dev/null 2>&1 ||
  die "Docker Compose (v2) n'est pas disponible — une installation récente de Docker Desktop l'inclut déjà."
command -v node >/dev/null 2>&1 ||
  die "Node.js n'est pas installé. Voir https://nodejs.org (version exacte dans .nvmrc), puis relancez ce script."
command -v pnpm >/dev/null 2>&1 ||
  die "pnpm n'est pas installé. Dans un terminal : « corepack enable » (fourni avec Node.js), puis relancez ce script."
command -v openssl >/dev/null 2>&1 ||
  die "openssl n'est pas installé. Sous Windows, utilisez Git Bash, qui l'inclut déjà."

echo "  Docker, Docker Compose, Node.js, pnpm, openssl : tous présents."

# --- 2. Fichier de configuration ------------------------------------------
step "Préparation de la configuration (.env)"
node "${SCRIPT_DIR}/configure-env.mjs" "${HOST}"

# shellcheck disable=SC1091
set -a && source .env && set +a

# --- 3. Certificats (chiffrement du lien) ---------------------------------
step "Certificats"
if [[ -f docker/tls/hq.crt && -f docker/tls/terminals.crt ]]; then
  echo "  Déjà présents — conservés."
else
  bash tools/tls/generate-self-signed.sh "${HOST}"
fi

# --- 4. Dépendances --------------------------------------------------------
step "Installation des dépendances (première fois : plusieurs minutes)"
pnpm install

# --- 5. Fond de carte -------------------------------------------------------
step "Fond de carte"
if [[ -f tools/tiles/data/sentinel.mbtiles ]]; then
  echo "  Déjà construit — conservé."
else
  echo "  Construction (accès Internet nécessaire une seule fois, plusieurs minutes)…"
  pnpm tiles:assets
  pnpm tiles:build
fi

# --- 6. Images et démarrage --------------------------------------------------
step "Construction des images (première fois : plusieurs minutes)"
"${COMPOSE[@]}" build

step "Démarrage du poste"
"${COMPOSE[@]}" up -d

step "Attente de la base de données"
ready=0
for _ in $(seq 1 30); do
  if "${COMPOSE[@]}" exec -T postgres pg_isready -U "${POSTGRES_USER:-sentinel}" -d "${POSTGRES_DB:-sentinel}" \
    >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 2
done
[[ "${ready}" -eq 1 ]] || die "La base de données ne répond pas après une minute. Voir : docker compose logs postgres"
echo "  Prête."

# --- 7. Base de données : structure puis comptes de démonstration ---------
step "Mise à jour de la base de données"
pnpm db:deploy

step "Création des comptes de démonstration"
echo "  Les identifiants ci-dessous ne seront plus jamais réaffichés — notez-les avant de continuer."
echo
pnpm db:seed

# --- 8. Icône de démarrage (Windows) ---------------------------------------
# `$OS` vaut `Windows_NT` sous Windows, y compris dans Git Bash — c'est la
# seule plateforme où « poser une icône sur le bureau » a un sens : sur
# macOS/Linux, quiconque installe ce poste sait déjà ouvrir un terminal.
if [[ "${OS:-}" == "Windows_NT" ]] && command -v powershell.exe >/dev/null 2>&1; then
  step "Icône de démarrage"
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools/install/create-desktop-shortcut.ps1
fi

# --- Fin -------------------------------------------------------------------
step "Installation terminée"

WEB_PORT="${WEB_TLS_PORT:-443}"
WEB_SUFFIX=""
[[ "${WEB_PORT}" == "443" ]] || WEB_SUFFIX=":${WEB_PORT}"

cat <<EOF

Le poste est accessible depuis un navigateur, sur cette machine et sur le
réseau local :

    https://${HOST}${WEB_SUFFIX}

Le certificat est auto-signé (installation d'évaluation) : le navigateur
affichera un avertissement à accepter une seule fois. Connectez-vous avec
l'un des comptes affichés ci-dessus ; un changement de mot de passe sera
demandé à la première connexion.
EOF

if [[ "${OS:-}" == "Windows_NT" ]]; then
  cat <<'EOF'

Une icône « SENTINEL » a été posée sur le bureau : un double-clic dessus
démarre le poste et ouvre le navigateur directement sur la bonne page — c'est
le geste à montrer à qui utilisera ce poste ensuite, rien d'autre.
EOF
fi

cat <<EOF

Pour arrêter le poste :   docker compose -f docker-compose.yml -f docker-compose.prod.yml down
Pour le relancer :        docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d

EOF
