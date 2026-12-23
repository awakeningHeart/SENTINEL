#!/usr/bin/env bash
#
# tools/tiles/assets.sh — glyphes et sprites du style (TASKS.md 6.3).
#
# Un style MapLibre ne se suffit pas à lui-même : sans glyphes il n'affiche
# aucun libellé, sans sprites aucune icône. Les deux sont d'ordinaire tirés
# d'une CDN publique — exactement ce que le poste ne peut pas faire
#. Ce script les produit localement.
#
#   glyphes  → data/fonts/Noto Sans Regular/{plage}.pbf
#              extraits de l'image tileserver-gl, qui les embarque déjà.
#              2,1 Mo de binaires : hors dépôt, comme les tuiles.
#   sprites  → apps/web/public/styles/sprite{,@2x}.{json,png}
#              engendrés par make-sprite.mjs, versionnés (2 Ko).
#
# À rejouer après un changement de version de l'image ou de make-sprite.mjs.
#
set -euo pipefail

TILESERVER_IMAGE="maptiler/tileserver-gl:v5.6.0"
FONT_FAMILY="Noto Sans Regular"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DATA_DIR="${SCRIPT_DIR}/data"
FONTS_DIR="${DATA_DIR}/fonts"

if ! command -v docker >/dev/null 2>&1; then
  echo "docker est requis : les glyphes sont extraits de ${TILESERVER_IMAGE}." >&2
  exit 1
fi

# Docker Desktop attend un chemin Windows là où Git Bash raisonne en /c/… ;
# `MSYS_NO_PATHCONV` protège en même temps le chemin *interne* au conteneur.
to_host_path() {
  if command -v cygpath >/dev/null 2>&1; then
    cygpath -w "$1"
  else
    printf '%s' "$1"
  fi
}

echo "→ Glyphes (${FONT_FAMILY})"

mkdir -p "${FONTS_DIR}"

# Un conteneur créé mais jamais démarré suffit à `docker cp` : rien ne
# s'exécute, on ne fait que lire une couche de l'image.
CONTAINER="sentinel-fonts-$$"
MSYS_NO_PATHCONV=1 docker create --name "${CONTAINER}" "${TILESERVER_IMAGE}" >/dev/null
trap 'docker rm -f "${CONTAINER}" >/dev/null 2>&1 || true' EXIT

rm -rf "${FONTS_DIR:?}/${FONT_FAMILY}"
MSYS_NO_PATHCONV=1 docker cp \
  "${CONTAINER}:/usr/src/app/node_modules/tileserver-gl-styles/fonts/${FONT_FAMILY}" \
  "$(to_host_path "${FONTS_DIR}")"

RANGES=$(find "${FONTS_DIR}/${FONT_FAMILY}" -name '*.pbf' | wc -l | tr -d ' ')
if [ "${RANGES}" -eq 0 ]; then
  echo "Aucune plage de glyphes extraite — l'image a peut-être changé de disposition." >&2
  exit 1
fi
echo "  ✓ ${RANGES} plages dans data/fonts/${FONT_FAMILY}"

echo "→ Sprites"
node "${SCRIPT_DIR}/make-sprite.mjs"

echo
echo "Suite : docker compose up -d tileserver"
