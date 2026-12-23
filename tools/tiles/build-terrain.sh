#!/usr/bin/env bash
#
# tools/tiles/build-terrain.sh — couche relief, optionnelle (TASKS.md 6.4).
#
# Produit `data/relief.mbtiles` : un modèle numérique de terrain encodé en
# terrain-RGB, que MapLibre sait lire comme source `raster-dem` pour ombrer le
# relief (`hillshade`) ou pour incliner la carte.
#
# Optionnelle veut dire optionnelle : la chaîne de la phase 6 fonctionne sans.
# Rien n'est câblé par défaut parce que tileserver-gl **refuse de démarrer** si
# une archive déclarée manque — il boucle au redémarrage en répétant « Not
# valid input file ». Une couche relief laissée déclarée « au cas où » ferait
# donc tomber le fond de carte entier sur un poste qui ne l'a pas construite.
# Ce script ne l'ajoute à la configuration qu'une fois le fichier produit.
#
# Source d'altitude : Copernicus DEM GLO-30 (30 m), dépôt public AWS, sans
# authentification. ARCHITECTURE.md §6.5 dit « SRTM 30 m » ; SRTM impose un
# compte Earthdata, ce qu'un script ne peut pas automatiser, et GLO-30 est plus
# récent à résolution égale.
#
# Usage :
#   ./build-terrain.sh --bbox=1.85,13.35,2.35,13.75
#   ./build-terrain.sh --input=/chemin/mnt.tif      # altitude déjà en main
#   ./build-terrain.sh --remove                     # retire la couche
#
set -euo pipefail

GDAL_IMAGE="ghcr.io/osgeo/gdal:ubuntu-small-3.13.3"
DEM_BUCKET="https://copernicus-dem-30m.s3.amazonaws.com"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DATA_DIR="${SCRIPT_DIR}/data"
DEM_DIR="${DATA_DIR}/sources/dem"
# Les fichiers intermédiaires vivent à part : mêlés aux modèles d'altitude, ils
# seraient repris comme sources à la course suivante.
WORK_DIR="${DATA_DIR}/sources/terrain"
CONFIG="${SCRIPT_DIR}/config/tileserver.json"

BBOX=""
INPUT=""
OUTPUT="relief.mbtiles"
MAX_ZOOM=12
REMOVE=0

usage() {
  sed -n '3,28p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  exit 0
}

for arg in "$@"; do
  case "${arg}" in
    --bbox=*)     BBOX="${arg#*=}" ;;
    --input=*)    INPUT="${arg#*=}" ;;
    --output=*)   OUTPUT="${arg#*=}" ;;
    --max-zoom=*) MAX_ZOOM="${arg#*=}" ;;
    --remove)     REMOVE=1 ;;
    -h|--help)    usage ;;
    *) echo "Option inconnue : ${arg}" >&2; exit 2 ;;
  esac
done

# Déclare (ou retire) la couche dans la configuration du serveur de tuiles.
# Le fichier est versionné : la modification se relit dans `git diff`, ce qui
# est exactement ce qu'on veut d'un changement de configuration de déploiement.
patch_config() {
  node - "$1" "${CONFIG}" "${OUTPUT}" <<'NODE'
const [, , action, configPath, output] = process.argv;
const fs = require('node:fs');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));

if (action === 'add')
  // `encoding` n'est pas décoratif : sans lui tileserver-gl refuse de
  // rendre l'altitude d'une tuile, et l'archive ne dit plus comment se lire.
  config.data.relief = { mbtiles: output, tilejson: { encoding: 'mapbox' } };
else delete config.data.relief;

fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
console.log(action === 'add' ? '  ✓ couche déclarée dans config/tileserver.json'
                             : '  ✓ couche retirée de config/tileserver.json');
NODE
}

if [ "${REMOVE}" -eq 1 ]; then
  patch_config remove
  # L'archive reste sur le disque : elle a coûté un téléchargement et un
  # calcul, et la retirer de la configuration suffit à éteindre la couche.
  # `rm data/relief.mbtiles` pour récupérer la place.
  echo "  · data/${OUTPUT} conservé"
  echo "Relancer : docker compose restart tileserver"
  exit 0
fi

if [ -z "${BBOX}" ] && [ -z "${INPUT}" ]; then
  echo "Il faut une emprise (--bbox) ou un fichier d'altitude (--input)." >&2
  echo "Voir ./build-terrain.sh --help" >&2
  exit 2
fi

if ! command -v docker >/dev/null 2>&1; then
  echo "docker est requis : la conversion tourne dans ${GDAL_IMAGE}." >&2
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

mkdir -p "${DEM_DIR}" "${WORK_DIR}"

if [ -n "${INPUT}" ]; then
  cp -f "${INPUT}" "${DEM_DIR}/$(basename "${INPUT}")"
else
  IFS=',' read -r MIN_LON MIN_LAT MAX_LON MAX_LAT <<< "${BBOX}"

  # GLO-30 est découpé en carrés d'un degré, nommés par leur coin sud-ouest.
  # `awk` sert de plancher : bash ne fait pas d'arithmétique décimale, et
  # tronquer « -0.4 » vers zéro donnerait le mauvais carré dans l'hémisphère sud.
  floor() { awk -v v="$1" 'BEGIN { printf "%d", (v < 0 && v != int(v)) ? int(v) - 1 : int(v) }'; }

  echo "→ Altitude Copernicus GLO-30"
  for lat in $(seq "$(floor "${MIN_LAT}")" "$(floor "${MAX_LAT}")"); do
    for lon in $(seq "$(floor "${MIN_LON}")" "$(floor "${MAX_LON}")"); do
      if [ "${lat}" -lt 0 ]; then NS=$(printf 'S%02d' $((-lat))); else NS=$(printf 'N%02d' "${lat}"); fi
      if [ "${lon}" -lt 0 ]; then EW=$(printf 'W%03d' $((-lon))); else EW=$(printf 'E%03d' "${lon}"); fi

      NAME="Copernicus_DSM_COG_10_${NS}_00_${EW}_00_DEM"
      TARGET="${DEM_DIR}/${NAME}.tif"

      if [ -f "${TARGET}" ]; then
        echo "  · ${NAME} (déjà là)"
        continue
      fi

      echo "  ↓ ${NAME}"
      # Un carré manquant n'est pas une erreur : en mer, il n'existe pas.
      if ! curl -fsSL --max-time 600 -o "${TARGET}" "${DEM_BUCKET}/${NAME}/${NAME}.tif"; then
        rm -f "${TARGET}"
        echo "    (absent du dépôt — mer ou hors couverture)"
      fi
    done
  done
fi

if [ -z "$(find "${DEM_DIR}" -name '*.tif' -print -quit)" ]; then
  echo "Aucune donnée d'altitude récupérée pour cette emprise." >&2
  exit 1
fi

echo "→ Mosaïque et reprojection"
# La liste est dressée ici, pas confiée à un `*` : `docker run` n'ouvre pas de
# shell dans le conteneur, et le motif serait développé côté hôte — contre une
# arborescence qui n'y existe pas — puis passé tel quel à GDAL.
DEM_FILES=()
while IFS= read -r file; do
  DEM_FILES+=("/data/sources/dem/$(basename "${file}")")
done < <(find "${DEM_DIR}" -maxdepth 1 -name '*.tif' | sort)

gdal gdalbuildvrt -overwrite /data/sources/terrain/mnt.vrt "${DEM_FILES[@]}" >/dev/null

WARP_ARGS=(-t_srs EPSG:3857 -r bilinear -dstnodata 0 -of GTiff
           -co COMPRESS=DEFLATE -co TILED=YES -overwrite)
if [ -n "${BBOX}" ]; then
  IFS=',' read -r MIN_LON MIN_LAT MAX_LON MAX_LAT <<< "${BBOX}"
  WARP_ARGS+=(-te_srs EPSG:4326 -te "${MIN_LON}" "${MIN_LAT}" "${MAX_LON}" "${MAX_LAT}")
fi
gdal gdalwarp "${WARP_ARGS[@]}" /data/sources/terrain/mnt.vrt /data/sources/terrain/mnt-3857.tif >/dev/null

echo "→ Encodage terrain-RGB"
# Convention Mapbox terrain-RGB, celle que MapLibre applique par défaut :
#   altitude = -10000 + (R × 65536 + G × 256 + B) × 0,1
# soit v = (altitude + 10000) × 10, réparti sur trois octets.
#
# `A * 1.0` force le calcul en flottant : le modèle est en entiers 16 bits, et
# (8848 + 10000) × 10 déborderait en repliant les sommets vers des altitudes
# négatives — une erreur qui ne se verrait que sur les plus hauts reliefs.
for band in 1 2 3; do
  case "${band}" in
    1) CALC="floor((A * 1.0 + 10000) * 10 / 65536) % 256" ;;
    2) CALC="floor((A * 1.0 + 10000) * 10 / 256) % 256" ;;
    3) CALC="floor((A * 1.0 + 10000) * 10) % 256" ;;
  esac
  gdal gdal_calc.py --quiet -A /data/sources/terrain/mnt-3857.tif \
    --outfile="/data/sources/terrain/rgb-${band}.tif" --calc="${CALC}" --type=Byte --overwrite
done

gdal gdalbuildvrt -overwrite -separate /data/sources/terrain/rgb.vrt \
  /data/sources/terrain/rgb-1.tif /data/sources/terrain/rgb-2.tif /data/sources/terrain/rgb-3.tif >/dev/null

echo "→ Tuilage"
rm -f "${DATA_DIR}/${OUTPUT}"
gdal gdal_translate -of MBTILES -co TILE_FORMAT=PNG -co ZOOM_LEVEL_STRATEGY=UPPER \
  "-co" "MAXZOOM=${MAX_ZOOM}" \
  /data/sources/terrain/rgb.vrt "/data/${OUTPUT}" >/dev/null

# Ré-échantillonnage au plus proche voisin, et pas de moyenne : une couleur
# terrain-RGB n'est pas une couleur, c'est un nombre écrit sur trois octets.
# Moyenner deux pixels voisins revient à moyenner leurs octets séparément, ce
# qui produit une altitude qui n'a rien à voir avec les deux d'origine.
gdal gdaladdo -r nearest "/data/${OUTPUT}" >/dev/null

SIZE=$(wc -c < "${DATA_DIR}/${OUTPUT}" | tr -d ' ')
echo
echo "✓ ${OUTPUT} — $(numfmt --to=iec --suffix=B "${SIZE}" 2>/dev/null || echo "${SIZE} octets")"

patch_config add

cat <<'NOTE'

Reste à faire, une fois pour toutes :

  1. docker compose restart tileserver

  2. Ajouter la source et la couche au style
     (apps/web/public/styles/sentinel-dark.json) :

     "sources": {
       "relief": {
         "type": "raster-dem",
         "tiles": ["/tiles/data/relief/{z}/{x}/{y}.png"],
         "encoding": "mapbox",
         "tileSize": 256,
         "maxzoom": 12
       }
     }

     puis, juste après la couche "fond" :

     {
       "id": "ombrage",
       "type": "hillshade",
       "source": "relief",
       "paint": {
         "hillshade-shadow-color": "#000000",
         "hillshade-highlight-color": "#2a3a4a",
         "hillshade-exaggeration": 0.35
       }
     }

Le test `tests/offline.test.ts` accepte cette seconde source sans modification :
elle est servie par /tiles comme le reste.
NOTE
