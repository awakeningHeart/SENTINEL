#!/usr/bin/env bash
#
# tools/backup/backup.sh — sauvegarde chiffrée de PostgreSQL (TASKS.md 8.3,
# SECURITY.md §5 : « sauvegardes chiffrées, procédure de restauration
# testée »).
#
# `pg_dump` tourne **dans** le conteneur `postgres` (`docker compose exec`) :
# le poste n'a pas besoin d'installer les outils client PostgreSQL sur l'hôte,
# seulement Docker — déjà requis pour tout le reste. Le format
# personnalisé (`-Fc`) est compressé et permet une restauration sélective avec
# `pg_restore`, ce qu'un export SQL brut ne permet pas.
#
# Le chiffrement, lui, se fait sur l'**hôte** : la clé (`BACKUP_ENCRYPTION_KEY`)
# ne doit jamais transiter par le conteneur ni finir dans ses journaux. AES-256
# via `openssl`, la même famille de primitives standard que le reste du dépôt
# (« pas de chiffrement propriétaire, TLS et primitives standard, rien
# d'autre »).
#
# Usage :
#   ./backup.sh                    # sauvegarde immédiate, rotation appliquée
#   BACKUP_RETENTION_DAYS=30 ./backup.sh
#
# Planification : voir crontab.example.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
ARCHIVE_DIR="${SCRIPT_DIR}/archives"

# Charge `.env` à la racine : même source que les applications Node
# (« un seul fichier d'environnement pour tout le monorepo »).
# `set -a` exporte tout ce que le fichier définit, le temps de la lecture.
if [[ -f "${ROOT_DIR}/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "${ROOT_DIR}/.env"
  set +a
fi

: "${POSTGRES_USER:=sentinel}"
: "${POSTGRES_DB:=sentinel}"
: "${BACKUP_RETENTION_DAYS:=14}"

# Sans valeur par défaut, à dessein (même choix que POSTGRES_PASSWORD et
# JWT_SECRET) : une clé de repli finirait par chiffrer une sauvegarde de
# production avec une valeur connue de tous, ce qui revient à ne pas chiffrer.
: "${BACKUP_ENCRYPTION_KEY:?BACKUP_ENCRYPTION_KEY est requis — voir .env.example}"

mkdir -p "${ARCHIVE_DIR}"

# Horodatage UTC, sans caractères qu'un nom de fichier
# n'aime pas.
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUTPUT="${ARCHIVE_DIR}/sentinel-${STAMP}.dump.enc"
TMP_OUTPUT="${OUTPUT}.tmp"

echo "[backup] sauvegarde de ${POSTGRES_DB} → $(basename "${OUTPUT}")"

# `-T` : pas de pseudo-TTY, indispensable pour qu'un flux binaire traverse le
# pipe sans que Docker ne le mange. `pipefail` (activé ci-dessus) fait échouer
# le script si `pg_dump` échoue, même si `openssl` réussit derrière — sans
# quoi une sauvegarde vide et « réussie » serait pire qu'une absence de
# sauvegarde : elle donnerait un faux sentiment de sécurité.
docker compose -f "${ROOT_DIR}/docker-compose.yml" exec -T postgres \
  pg_dump -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" -Fc \
  | openssl enc -aes-256-cbc -pbkdf2 -salt -pass env:BACKUP_ENCRYPTION_KEY \
    -out "${TMP_OUTPUT}"

# Une sauvegarde anormalement petite est le signe d'un échec silencieux en
# amont du pipe (base inaccessible, `pg_dump` qui n'a écrit qu'une en-tête) :
# mieux vaut refuser de la garder que la découvrir illisible le jour où on en
# a besoin.
MIN_BYTES=1024
SIZE="$(wc -c < "${TMP_OUTPUT}")"
if (( SIZE < MIN_BYTES )); then
  rm -f "${TMP_OUTPUT}"
  echo "[backup] échec : sortie de ${SIZE} octet(s), en dessous du minimum plausible (${MIN_BYTES})" >&2
  exit 1
fi

mv "${TMP_OUTPUT}" "${OUTPUT}"
echo "[backup] écrit : $(basename "${OUTPUT}") (${SIZE} octets)"

# Rotation : ne s'applique qu'à ce répertoire d'archives, pas à la rétention
# des positions (TASKS.md 8.4, 180 jours) — deux mécanismes distincts pour
# deux données distinctes.
DELETED=0
while IFS= read -r -d '' old; do
  rm -f "${old}"
  DELETED=$((DELETED + 1))
done < <(find "${ARCHIVE_DIR}" -name 'sentinel-*.dump.enc' -mtime "+${BACKUP_RETENTION_DAYS}" -print0)

if (( DELETED > 0 )); then
  echo "[backup] rotation : ${DELETED} archive(s) de plus de ${BACKUP_RETENTION_DAYS} j supprimée(s)"
fi
