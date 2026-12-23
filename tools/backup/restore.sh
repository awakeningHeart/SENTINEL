#!/usr/bin/env bash
#
# tools/backup/restore.sh — restauration d'une sauvegarde chiffrée (TASKS.md
# 8.3, SECURITY.md §5).
#
# Restaure par défaut dans une base **distincte** de celle en service
# (`sentinel_restore_test`), jamais `sentinel` elle-même sans un geste
# explicite (`--confirm`) : une procédure de restauration qu'on ne peut
# essayer qu'en écrasant la base en service ne serait jamais essayée. C'est
# exactement ce que SECURITY.md §5 distingue — « testée, pas seulement
# écrite ».
#
# Usage :
#   ./restore.sh archives/sentinel-20260901T030000Z.dump.enc
#   ./restore.sh <archive> --target-db=sentinel_verif
#   ./restore.sh <archive> --target-db=sentinel --confirm   # écrase la base en service

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
COMPOSE_FILE="${ROOT_DIR}/docker-compose.yml"

if [[ -f "${ROOT_DIR}/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "${ROOT_DIR}/.env"
  set +a
fi

: "${POSTGRES_USER:=sentinel}"
: "${POSTGRES_DB:=sentinel}"
: "${BACKUP_ENCRYPTION_KEY:?BACKUP_ENCRYPTION_KEY est requis — voir .env.example}"

ARCHIVE=""
TARGET_DB="sentinel_restore_test"
CONFIRM=0

for arg in "$@"; do
  case "${arg}" in
    # `pnpm db:restore -- <args>` transmet le `--` littéralement — `npm`
    # aussi, selon la version. Un séparateur d'options vide n'est pas une
    # option inconnue.
    --) ;;
    --target-db=*) TARGET_DB="${arg#--target-db=}" ;;
    --confirm) CONFIRM=1 ;;
    -*)
      echo "[restore] option inconnue : ${arg}" >&2
      exit 1
      ;;
    *) ARCHIVE="${arg}" ;;
  esac
done

if [[ -z "${ARCHIVE}" ]]; then
  echo "usage : $(basename "$0") <archive.dump.enc> [--target-db=nom] [--confirm]" >&2
  exit 1
fi

if [[ ! -f "${ARCHIVE}" ]]; then
  echo "[restore] introuvable : ${ARCHIVE}" >&2
  exit 1
fi

# Le seul garde-fou de ce script : restaurer par-dessus la base en service
# exige le geste explicite. Une faute de frappe sur `--target-db` ne suffit
# jamais à écraser `sentinel`.
if [[ "${TARGET_DB}" == "${POSTGRES_DB}" && "${CONFIRM}" -ne 1 ]]; then
  echo "[restore] cible = base en service (${POSTGRES_DB}) sans --confirm : refusé" >&2
  echo "[restore] ajoutez --confirm si c'est réellement l'intention" >&2
  exit 1
fi

WORKDIR="$(mktemp -d)"
trap 'rm -rf "${WORKDIR}"' EXIT

echo "[restore] déchiffrement de $(basename "${ARCHIVE}")"
openssl enc -d -aes-256-cbc -pbkdf2 -salt -pass env:BACKUP_ENCRYPTION_KEY \
  -in "${ARCHIVE}" -out "${WORKDIR}/restore.dump"

echo "[restore] préparation de la base cible « ${TARGET_DB} »"
# `SELECT ... WHERE NOT EXISTS` plutôt que `CREATE DATABASE IF NOT EXISTS`,
# que PostgreSQL ne connaît pas : la commande n'a pas de variante idempotente.
docker compose -f "${COMPOSE_FILE}" exec -T postgres \
  psql -U "${POSTGRES_USER}" -d postgres -v ON_ERROR_STOP=1 -tAc \
  "SELECT 1 FROM pg_database WHERE datname = '${TARGET_DB}'" \
  | grep -q 1 \
  || docker compose -f "${COMPOSE_FILE}" exec -T postgres \
    createdb -U "${POSTGRES_USER}" -O "${POSTGRES_USER}" "${TARGET_DB}"

# Chemin dans le conteneur. Deux formes : `docker compose cp` accepte le
# préfixe `postgres:` sans qu'une barre oblique simple soit mal interprétée,
# mais un argument **nu** comme celui de `pg_restore` ci-dessous ressemble à
# un chemin absolu que Git Bash (MSYS) traduirait en syntaxe Windows avant de
# l'exécuter — `//tmp/...` y échappe, et reste équivalent à `/tmp/...` sur
# Linux/macOS, où le problème n'existe pas.
CONTAINER_PATH="/tmp/sentinel-restore.dump"
EXEC_PATH="/${CONTAINER_PATH}"

# Copié dans le conteneur plutôt que tuyauté : `pg_restore` du format
# personnalisé (`-Fc`) doit pouvoir chercher (`seek`) dans le fichier pour
# restaurer par sections, ce qu'un flux `stdin` ne permet pas.
docker compose -f "${COMPOSE_FILE}" cp "${WORKDIR}/restore.dump" "postgres:${CONTAINER_PATH}"

echo "[restore] restauration dans « ${TARGET_DB} »"
# `--clean --if-exists` : une base cible déjà restaurée une fois (essai
# précédent de cette même procédure) se réécrit proprement, sans réclamer une
# base vide en préalable.
docker compose -f "${COMPOSE_FILE}" exec -T postgres \
  pg_restore -U "${POSTGRES_USER}" -d "${TARGET_DB}" \
  --clean --if-exists --no-owner --exit-on-error \
  "${EXEC_PATH}"

docker compose -f "${COMPOSE_FILE}" exec -T postgres rm -f "${EXEC_PATH}"

echo "[restore] terminé — base « ${TARGET_DB} » restaurée depuis $(basename "${ARCHIVE}")"
