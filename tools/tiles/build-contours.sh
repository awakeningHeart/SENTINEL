#!/usr/bin/env bash
#
# tools/tiles/build-contours.sh — courbes de niveau, à partir du même modèle
# d'altitude que le relief.
#
# Produit `data/courbes.mbtiles` : des tuiles **vectorielles** portant les
# isohypses, que le style dessine en traits fins. L'ombrage (`build-terrain.sh`)
# donne la forme du terrain d'un coup d'œil ; les courbes en donnent la mesure —
# on lit une altitude, une pente, un col. Les deux ensemble font la lecture
# topographique d'une carte d'état-major.
#
# Le modèle d'altitude n'est pas retéléchargé : ce script consomme la mosaïque
# reprojetée que `build-terrain.sh` a laissée dans `data/sources/terrain/`.
# C'est une dépendance réelle et non une commodité — deux jeux de courbes et
# d'ombrages tirés de modèles différents ne se superposeraient pas.
#
# Usage :
#   ./build-contours.sh                      # équidistance 10 m
#   ./build-contours.sh --interval=20
#   ./build-contours.sh --remove             # retire la couche
#
set -euo pipefail

GDAL_IMAGE="ghcr.io/osgeo/gdal:ubuntu-small-3.13.3"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DATA_DIR="${SCRIPT_DIR}/data"
TERRAIN_DIR="${DATA_DIR}/sources/terrain"
WORK_DIR="${DATA_DIR}/sources/contours"
CONFIG="${SCRIPT_DIR}/config/tileserver.json"

# Le modèle produit par build-terrain.sh, déjà reprojeté en 3857.
DEM="/data/sources/terrain/mnt-3857.tif"

INTERVAL=10
MAX_ZOOM=14
# En deçà, une courbe de niveau n'est plus lisible : les traits se touchent et
# la carte devient un aplat. C'est aussi ce qui évite de tuiler pour rien.
MIN_ZOOM=11
OUTPUT="courbes.mbtiles"
REMOVE=0

usage() {
  sed -n '3,20p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  exit 0
}

for arg in "$@"; do
  case "${arg}" in
    --interval=*) INTERVAL="${arg#*=}" ;;
    --max-zoom=*) MAX_ZOOM="${arg#*=}" ;;
    --min-zoom=*) MIN_ZOOM="${arg#*=}" ;;
    --output=*)   OUTPUT="${arg#*=}" ;;
    --remove)     REMOVE=1 ;;
    -h|--help)    usage ;;
    *) echo "Option inconnue : ${arg}" >&2; exit 2 ;;
  esac
done

# Déclare (ou retire) la couche dans la configuration du serveur de tuiles.
patch_config() {
  node - "$1" "${CONFIG}" "${OUTPUT}" <<'NODE'
const [, , action, configPath, output] = process.argv;
const fs = require('node:fs');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));

if (action === 'add') config.data.courbes = { mbtiles: output };
else delete config.data.courbes;

fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
console.log(action === 'add' ? '  ✓ couche déclarée dans config/tileserver.json'
                             : '  ✓ couche retirée de config/tileserver.json');
NODE
}

if [ "${REMOVE}" -eq 1 ]; then
  patch_config remove
  rm -f "${DATA_DIR}/${OUTPUT}"
  echo "  ✓ ${OUTPUT} supprimée"
  exit 0
fi

if ! command -v docker >/dev/null 2>&1; then
  echo "docker est requis : la conversion tourne dans ${GDAL_IMAGE}." >&2
  exit 1
fi

if [ ! -f "${TERRAIN_DIR}/mnt-3857.tif" ]; then
  cat >&2 <<'MSG'
Modèle d'altitude introuvable (data/sources/terrain/mnt-3857.tif).

Les courbes se calculent sur le même modèle que l'ombrage. Produisez-le
d'abord, sur l'emprise voulue :

  pnpm tiles:terrain -- --bbox=<ouest,sud,est,nord>
MSG
  exit 1
fi

to_host_path() {
  if command -v cygpath >/dev/null 2>&1; then cygpath -w "$1"; else printf '%s' "$1"; fi
}

gdal() {
  MSYS_NO_PATHCONV=1 docker run --rm \
    -v "$(to_host_path "${DATA_DIR}"):/data" \
    "${GDAL_IMAGE}" "$@"
}

mkdir -p "${WORK_DIR}"

echo "→ Calcul des isohypses (équidistance ${INTERVAL} m)"
rm -f "${WORK_DIR}/courbes.gpkg"
# `-a alt` nomme l'attribut d'altitude ; sans lui, la couche ne porterait que
# des géométries, et le style ne pourrait ni étiqueter ni distinguer les
# courbes maîtresses.
gdal gdal_contour -a alt -i "${INTERVAL}" -f GPKG -nln courbes \
  "${DEM}" /data/sources/contours/courbes.gpkg >/dev/null

echo "→ Tuilage vectoriel (zoom ${MIN_ZOOM}–${MAX_ZOOM})"
rm -f "${DATA_DIR}/${OUTPUT}"
# `maitresse` est calculée ici, une fois, plutôt qu'à l'affichage : une
# expression MapLibre ne sait pas faire de modulo sur un attribut, et le style
# devrait sinon énumérer les altitudes. Une courbe sur cinq est renforcée —
# c'est la convention des cartes au 1:50 000.
gdal ogr2ogr -f MBTILES "/data/${OUTPUT}" /data/sources/contours/courbes.gpkg \
  -dialect SQLITE \
  -sql "SELECT geom, CAST(alt AS INTEGER) AS alt, CASE WHEN CAST(alt AS INTEGER) % $((INTERVAL * 5)) = 0 THEN 1 ELSE 0 END AS maitresse FROM courbes" \
  -nln courbes \
  -dsco "MINZOOM=${MIN_ZOOM}" -dsco "MAXZOOM=${MAX_ZOOM}" \
  -dsco "DESCRIPTION=Courbes de niveau ${INTERVAL} m — Copernicus DEM GLO-30" >/dev/null

SIZE=$(wc -c < "${DATA_DIR}/${OUTPUT}" | tr -d ' ')
echo
echo "✓ ${OUTPUT} — $(numfmt --to=iec --suffix=B "${SIZE}" 2>/dev/null || echo "${SIZE} octets")"

patch_config add

cat <<'NOTE'

Reste à faire :

  1. docker compose restart tileserver
  2. Le style (apps/web/public/styles/sentinel-dark.json) porte déjà les
     couches « courbes » et « courbes-maitresses » ; elles restent vides tant
     que l'archive n'existe pas, et s'allument dès qu'elle est servie.
NOTE
