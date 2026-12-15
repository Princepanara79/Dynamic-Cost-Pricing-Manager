#!/usr/bin/env sh
set -eu

SOURCE_URL="${DATABASE_URL:?Set DATABASE_URL}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
TS="$(date -u +%Y%m%d_%H%M%S)"
OUT_FILE="${BACKUP_DIR}/manufacturing_costing_${TS}.dump"

mkdir -p "$BACKUP_DIR"
pg_dump --format=custom --no-owner --no-acl --file="$OUT_FILE" "$SOURCE_URL"
pg_restore --list "$OUT_FILE" >/dev/null

# Optional off-site encryption hook (e.g. gpg / age) when BACKUP_PASSPHRASE is configured
if [ -n "${BACKUP_PASSPHRASE:-}" ] && command -v gpg >/dev/null 2>&1; then
  gpg --batch --yes --passphrase "$BACKUP_PASSPHRASE" -c "$OUT_FILE"
  rm -f "$OUT_FILE"
  OUT_FILE="${OUT_FILE}.gpg"
fi

# Prune backups older than retention window
find "$BACKUP_DIR" -type f \( -name "*.dump" -o -name "*.dump.gpg" \) -mtime +"$RETENTION_DAYS" -delete || true

echo "Verified backup written to $OUT_FILE"
