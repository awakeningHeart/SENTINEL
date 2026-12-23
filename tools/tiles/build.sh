#!/usr/bin/env bash
#
# tools/tiles/build.sh — construction du fond de carte hors-ligne (TASKS.md 6.1).
#
# Chaîne : extrait OpenStreetMap (.osm.pbf) → tuiles vectorielles (.mbtiles),
# zoom 0 à 14, schéma OpenMapTiles, produit par planetiler dans un conteneur.
#
# Pourquoi un conteneur plutôt que planetiler en local : c'est un programme
# Java, et le poste de commandement n'a pas de JVM. L'image porte la
# sienne ; rien n'est installé sur l'hôte.
#
# Le réseau n'est nécessaire qu'ici. Une fois le .mbtiles produit, plus rien
# dans la chaîne cartographique ne sort de la machine.
#
# Usage :
#   ./build.sh                                  # Niger entier, zoom 0–14
#   ./build.sh --bbox=1.85,13.35,2.35,13.75     # Niamey seul, construction rapide
#   ./build.sh --area=mali --output=mali.mbtiles
#   ./build.sh --input=/chemin/extrait.osm.pbf  # extrait déjà téléchargé
#
set -euo pipefail

PLANETILER_IMAGE="ghcr.io/onthegomap/planetiler:0.10.2"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DATA_DIR="${SCRIPT_DIR}/data"

# Zone Geofabrik par défaut. `ARCHITECTURE.md` §6 donne le Niger comme ordre de
# grandeur de référence : moins de 2 Go en zoom 0–14.
AREA="niger"
BBOX=""
INPUT=""
OUTPUT="sentinel.mbtiles"
MIN_ZOOM=0
MAX_ZOOM=14
# Deux langues : celle de l'interface et celle des données OSM internationales.
# Le jeu par défaut de planetiler en embarque quatre-vingts et gonfle chaque
# tuile d'étiquettes que personne ne lira ici.
LANGUAGES="fr,en"
MEMORY="4g"
FORCE=0

usage() {
  sed -n '3,25p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  exit 0
}

for arg in "$@"; do
  case "${arg}" in
    --area=*)     AREA="${arg#*=}" ;;
    --bbox=*)     BBOX="${arg#*=}" ;;
    --input=*)    INPUT="${arg#*=}" ;;
    --output=*)   OUTPUT="${arg#*=}" ;;
    --min-zoom=*) MIN_ZOOM="${arg#*=}" ;;
    --max-zoom=*) MAX_ZOOM="${arg#*=}" ;;
    --languages=*) LANGUAGES="${arg#*=}" ;;
    --memory=*)   MEMORY="${arg#*=}" ;;
    --force)      FORCE=1 ;;
    -h|--help)    usage ;;
    *)
      echo "Option inconnue : ${arg}" >&2
      echo "Voir ./build.sh --help" >&2
      exit 2
      ;;
  esac
done

if ! command -v docker >/dev/null 2>&1; then
  echo "docker est requis : la construction tourne dans ${PLANETILER_IMAGE}." >&2
  exit 1
fi

# `--max-zoom` au-delà de 14 quadruple le poids par niveau sans rien apporter
# à un suivi de véhicules : au zoom 14 une tuile couvre déjà environ 2,5 km.
# MapLibre sur-zoome les tuiles vectorielles sans perte de netteté.
if [ "${MAX_ZOOM}" -gt 16 ]; then
  echo "planetiler ne dépasse pas le zoom 16, et 14 suffit (ARCHITECTURE.md §6)." >&2
  exit 2
fi

mkdir -p "${DATA_DIR}/sources"

# Docker Desktop attend un chemin Windows ; Git Bash raisonne en /c/…
# `MSYS_NO_PATHCONV` empêche par ailleurs la traduction des chemins *internes*
# au conteneur (/data deviendrait C:\Program Files\Git\data).
to_host_path() {
  if command -v cygpath >/dev/null 2>&1; then
    cygpath -w "$1"
  else
    printf '%s' "$1"
  fi
}

PLANETILER_ARGS=(
  "--download-dir=/data/sources"
  "--output=/data/${OUTPUT}"
  "--minzoom=${MIN_ZOOM}"
  "--maxzoom=${MAX_ZOOM}"
  "--languages=${LANGUAGES}"
  # Les traductions Wikidata sont un aller-retour réseau supplémentaire pour
  # des libellés que le poste n'affiche pas : l'interface est en français et
  # les noms OSM locaux le sont déjà.
  "--use-wikidata=false"
)

if [ -n "${INPUT}" ]; then
  if [ ! -f "${INPUT}" ]; then
    echo "Extrait introuvable : ${INPUT}" >&2
    exit 1
  fi
  cp -n "${INPUT}" "${DATA_DIR}/sources/$(basename "${INPUT}")" 2>/dev/null || true
  PLANETILER_ARGS+=("--osm-path=/data/sources/$(basename "${INPUT}")")
  # Les fonds planétaires (littoraux, Natural Earth) restent nécessaires même
  # avec un extrait fourni : ils portent les zoom 0–5.
  PLANETILER_ARGS+=("--download")
else
  PLANETILER_ARGS+=("--area=${AREA}" "--download")
fi

if [ -n "${BBOX}" ]; then
  PLANETILER_ARGS+=("--bounds=${BBOX}")
fi

if [ "${FORCE}" -eq 1 ] || [ -f "${DATA_DIR}/${OUTPUT}" ]; then
  PLANETILER_ARGS+=("--force")
fi

echo "─────────────────────────────────────────────────────────────"
echo " SENTINEL — construction du fond de carte"
echo "   zone     : ${INPUT:-${AREA}}${BBOX:+  (découpé sur ${BBOX})}"
echo "   zoom     : ${MIN_ZOOM} → ${MAX_ZOOM}"
echo "   sortie   : ${DATA_DIR}/${OUTPUT}"
echo "   mémoire  : ${MEMORY}"
echo "─────────────────────────────────────────────────────────────"
echo
echo "Premier lancement : environ 1,5 Go de sources planétaires (littoraux,"
echo "Natural Earth, centres de lacs) sont téléchargés dans data/sources et"
echo "réutilisés ensuite. C'est le seul moment où la chaîne a besoin d'Internet."
echo

MSYS_NO_PATHCONV=1 docker run --rm \
  -e JAVA_TOOL_OPTIONS="-Xmx${MEMORY}" \
  -v "$(to_host_path "${DATA_DIR}"):/data" \
  "${PLANETILER_IMAGE}" \
  "${PLANETILER_ARGS[@]}"

if [ ! -f "${DATA_DIR}/${OUTPUT}" ]; then
  echo "planetiler s'est terminé sans produire ${OUTPUT}." >&2
  exit 1
fi

SIZE_BYTES=$(wc -c < "${DATA_DIR}/${OUTPUT}" | tr -d ' ')
SIZE_HUMAN=$(numfmt --to=iec --suffix=B "${SIZE_BYTES}" 2>/dev/null || echo "${SIZE_BYTES} octets")

echo
echo "✓ ${OUTPUT} — ${SIZE_HUMAN}"

# Contrôle de poids demandé par ARCHITECTURE.md §6.6. Un dépassement n'est pas
# une erreur — c'est peut-être une zone plus vaste — mais il doit se voir.
if [ "${SIZE_BYTES}" -gt $((2 * 1024 * 1024 * 1024)) ]; then
  echo "⚠ Au-delà des 2 Go de référence d'ARCHITECTURE.md §6.6." >&2
  echo "  Réduire l'emprise (--bbox) ou le zoom (--max-zoom) si la place manque." >&2
fi

echo
echo "Suite : ./assets.sh   (glyphes et sprites), puis  docker compose up -d tileserver"
