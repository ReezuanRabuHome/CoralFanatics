#!/usr/bin/env bash
# Encrypted backup of the shop's database (Deliverable 9 §9). Nightly from root's crontab on the server (deploy/README.md).
# The droplet's clock is UTC, so 19:15 UTC is 03:15 in Singapore:
#   15 19 * * * cd /opt/coralfanatics && deploy/backup.sh >> /var/log/coralfanatics-backup.log 2>&1
# 1. pg_dump -Fc inside the db container, so the dump matches the server's PostgreSQL version.
# 2. Encrypted with age to BACKUP_AGE_RECIPIENT, a public key. Its private half stays offline with the owner, so the
#    server can write backups but never read them. Nothing unencrypted is written to disk.
# 3. Kept in BACKUP_DIR: daily/ (the newest 30) and monthly/ (the first backup of each month, the newest 12).
# 4. Copied to the private R2 bucket BACKUP_R2_BUCKET with rclone, when it is set; skipped otherwise.
# Settings come from the environment, else from deploy/backup.env (host only, chmod 600; ENV_FILE to use another file).
# No container reads that file, so the backup token never reaches the app.
# PG_LOCAL=1 runs pg_dump here instead of in the container (tests; it then uses the PG* connection variables).
set -euo pipefail
umask 077

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${ENV_FILE:-$here/backup.env}"
COMPOSE_FILE="${COMPOSE_FILE:-$here/docker-compose.prod.yml}"
DB_USER="${POSTGRES_USER:-coralfanatics}"
DB_NAME="${POSTGRES_DB:-coralfanatics}"
KEEP_DAILY=30
KEEP_MONTHLY=12

die() {
  echo "backup: $*" >&2
  exit 1
}
log() { echo "backup: $(date -u +%Y-%m-%dT%H:%M:%SZ) $*"; }

# A setting: from the environment if set there, else the last NAME= line of ENV_FILE (surrounding quotes removed).
setting() {
  local name="$1" line
  if [[ -n "${!name:-}" ]]; then
    printf '%s' "${!name}"
    return
  fi
  [[ -f "$ENV_FILE" ]] || return 0
  line="$(grep -E "^${name}=" "$ENV_FILE" | tail -n 1 || true)"
  line="${line#*=}"
  line="${line%\"}"
  line="${line#\"}"
  printf '%s' "$line"
}

# A PostgreSQL tool: inside the db container, or here with PG_LOCAL=1.
pg() {
  if [[ "${PG_LOCAL:-0}" == 1 ]]; then
    "$@"
  else
    docker compose -f "$COMPOSE_FILE" exec -T db "$@"
  fi
}

# Deletes all but the newest $2 backups in folder $1 (the names sort by date).
prune() {
  local folder="$1" keep="$2" f
  local -a files
  mapfile -t files < <(find "$folder" -maxdepth 1 -type f -name 'coralfanatics-*.dump.age' -printf '%f\n' | sort -r)
  for f in "${files[@]:$keep}"; do
    rm -f -- "${folder:?}/$f"
    log "removed old backup $folder/$f"
  done
}

recipient="$(setting BACKUP_AGE_RECIPIENT)"
[[ -n "$recipient" ]] || die "BACKUP_AGE_RECIPIENT is not set: refusing to make a backup that isn't encrypted"
[[ "$recipient" =~ ^age1[02-9ac-hj-np-z]{58}$ ]] || die "BACKUP_AGE_RECIPIENT must be an age public key (age1…), never the private key"
command -v age > /dev/null || die "age is not installed (sudo apt install age)"

dir="$(setting BACKUP_DIR)"
dir="${dir:-/var/backups/coralfanatics}"
[[ "$dir" == /* ]] || die "BACKUP_DIR must be a full path, such as /var/backups/coralfanatics"
mkdir -p "$dir/daily" "$dir/monthly"

name="coralfanatics-$(date -u +%Y%m%d-%H%M%S)Z.dump.age"
partial="$dir/daily/.$name.partial"
trap 'rm -f -- "$partial"' EXIT

log "dumping $DB_NAME"
pg pg_dump --format=custom -U "$DB_USER" -d "$DB_NAME" | age --encrypt --recipient "$recipient" --output "$partial"
[[ "$(head -c 21 "$partial")" == "age-encryption.org/v1" ]] || die "the encrypted file doesn't look like age output"
mv -- "$partial" "$dir/daily/$name"
log "wrote $dir/daily/$name ($(du -h "$dir/daily/$name" | cut -f1))"

month="$(date -u +%Y%m)"
monthly=""
if ! compgen -G "$dir/monthly/coralfanatics-${month}*.dump.age" > /dev/null; then
  monthly="$dir/monthly/$name"
  ln -- "$dir/daily/$name" "$monthly" 2> /dev/null || cp -- "$dir/daily/$name" "$monthly"
  log "kept as this month's backup: $monthly"
fi

prune "$dir/daily" "$KEEP_DAILY"
prune "$dir/monthly" "$KEEP_MONTHLY"

bucket="$(setting BACKUP_R2_BUCKET)"
if [[ -z "$bucket" ]]; then
  log "BACKUP_R2_BUCKET is not set: this backup stays on this server only"
else
  command -v rclone > /dev/null || die "rclone is not installed (sudo apt install rclone), so the off-site copy can't be made"
  account="$(setting BACKUP_R2_ACCOUNT_ID)"
  key_id="$(setting BACKUP_R2_ACCESS_KEY_ID)"
  secret="$(setting BACKUP_R2_SECRET_ACCESS_KEY)"
  [[ "$account" =~ ^[A-Za-z0-9]+$ ]] || die "BACKUP_R2_ACCOUNT_ID must be the Cloudflare account ID"
  [[ "$bucket" =~ ^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$ ]] || die "BACKUP_R2_BUCKET must be an R2 bucket name"
  [[ -n "$key_id" && -n "$secret" ]] || die "BACKUP_R2_ACCESS_KEY_ID and BACKUP_R2_SECRET_ACCESS_KEY are needed for the off-site copy"
  # rclone reads the remote from these variables: no config file, and the keys never appear on a command line.
  export RCLONE_CONFIG_R2_TYPE=s3 RCLONE_CONFIG_R2_PROVIDER=Cloudflare RCLONE_CONFIG_R2_NO_CHECK_BUCKET=true
  export RCLONE_CONFIG_R2_ENDPOINT="https://${account}.r2.cloudflarestorage.com"
  export RCLONE_CONFIG_R2_ACCESS_KEY_ID="$key_id" RCLONE_CONFIG_R2_SECRET_ACCESS_KEY="$secret"
  rclone copyto --s3-no-check-bucket "$dir/daily/$name" "r2:$bucket/daily/$name"
  [[ -z "$monthly" ]] || rclone copyto --s3-no-check-bucket "$monthly" "r2:$bucket/monthly/$name"
  # R2 keeps 30 daily and 12 monthly copies by its own lifecycle rules (deploy/README.md), so nothing is deleted from here.
  log "copied to R2 bucket $bucket"
fi

date -u +%Y-%m-%dT%H:%M:%SZ > "$dir/last-success"
log "done"
