#!/usr/bin/env bash
#
# tools/tls/generate-self-signed.sh — certificats de démonstration
# (TASKS.md 8.6, SECURITY.md §4 : « TLS obligatoire partout, y compris sur
# l'ingestion. Certificat interne accepté »).
#
# Ce script produit des certificats **auto-signés**, pour évaluer le
# démonstrateur sans dépendre d'une autorité — jamais pour un déploiement
# réel. SECURITY.md §8 le dit sans détour : « ce dépôt n'est pas homologué ».
# Un déploiement opérationnel doit fournir ses propres certificats, émis par
# l'autorité compétente ; ce script n'a alors plus lieu d'être — il suffit
# de déposer les fichiers `.crt`/`.key` fournis dans `docker/tls/`, sous les
# noms attendus par `docker-compose.prod.yml`.
#
# Deux certificats, pour les deux réseaux (docker-compose.yml) : l'un sert
# le poste de commandement (web + API), l'autre sert l'ingestion, seule
# exposée au réseau des terminaux. Un certificat commun aux deux effacerait
# la frontière que la segmentation réseau établit déjà.
#
# Usage :
#   ./generate-self-signed.sh [nom-d-hote-ou-IP-du-poste]
#   ./generate-self-signed.sh sentinel.exemple.local

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)/docker/tls"
HOST="${1:-localhost}"
DAYS=825

mkdir -p "${OUT_DIR}"

generate() {
  local name="$1"
  local san="$2"

  echo "[tls] ${name} (SAN : ${san})"
  # `MSYS2_ARG_CONV_EXCL="/O="` : sous Git Bash, un argument qui commence par
  # `/` est traduit en chemin Windows avant d'atteindre `openssl.exe` — y
  # compris `-subj "/O=…"`, qui n'est pourtant pas un chemin. Cette variable
  # exclut les arguments commençant par ce préfixe précis de la traduction ;
  # ignorée sur Linux/macOS, où le problème n'existe pas.
  MSYS2_ARG_CONV_EXCL="/O=" openssl req -x509 -nodes -newkey rsa:2048 -days "${DAYS}" \
    -keyout "${OUT_DIR}/${name}.key" \
    -out "${OUT_DIR}/${name}.crt" \
    -subj "/O=SENTINEL — demonstrateur/CN=${HOST}" \
    -addext "subjectAltName=${san}" \
    2>/dev/null
}

# `IP.1` en plus de `DNS.1` : un opérateur qui rejoint le poste par son
# adresse plutôt qu'un nom (le cas le plus courant sur un réseau isolé, sans
# DNS interne) verrait sinon Chrome refuser le certificat pour absence de
# nom correspondant, quel que soit le `-subj` déclaré.
SAN="DNS:${HOST},DNS:localhost,IP:127.0.0.1"

generate hq "${SAN}"
generate terminals "${SAN}"

echo "[tls] écrits dans ${OUT_DIR}"
echo "[tls] rappel : usage démonstration uniquement (SECURITY.md §8) — un déploiement réel fournit ses propres certificats"
