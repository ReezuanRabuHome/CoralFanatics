#!/usr/bin/env bash
# Restores an encrypted backup into an empty scratch database, to check it (monthly restore test) or to copy data
# back by hand. It never writes into a database that already has tables, and never into the shop's own database.
#   deploy/restore.sh --key <age key file> --file <backup .dump.age> --db <scratch database> [--compare <database>]
# --key   the owner's age private key file, brought for this run only (a USB stick, or a file deleted afterwards).
#         It is read by age and never copied or stored.
# --db    the scratch database, e.g. coralfanatics_restore_test. Created when missing; refused if it has any tables.
# --compare  also counts the rows of that database (e.g. coralfanatics) beside the restored ones.
# Afterwards it prints the row count of every table, checked against the backup's table list.
# PG_LOCAL=1 runs the PostgreSQL tools here instead of in the db container (tests; it then uses the PG* variables).
set -euo pipefail
umask 077

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE_FILE="${COMPOSE_FILE:-$here/docker-compose.prod.yml}"
DB_USER="${POSTGRES_USER:-coralfanatics}"
LIVE_DB="${POSTGRES_DB:-coralfanatics}"

die() {
  echo "restore: $*" >&2
  exit 1
}
usage() { die "usage: deploy/restore.sh --key <age key file> --file <backup .dump.age> --db <scratch database> [--compare <database>]"; }

pg() {
  if [[ "${PG_LOCAL:-0}" == 1 ]]; then
    "$@"
  else
    docker compose -f "$COMPOSE_FILE" exec -T db "$@"
  fi
}
# One value or rows from a query in database $1 (tab-separated, no headings).
sql() { pg psql -X -v ON_ERROR_STOP=1 -U "$DB_USER" -d "$1" -At -F $'\t' -c "$2"; }
decrypt() { age --decrypt --identity "$key" "$file"; }

key="" file="" db="" compare=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --key) key="${2:-}" ;;
    --file) file="${2:-}" ;;
    --db) db="${2:-}" ;;
    --compare) compare="${2:-}" ;;
    *) usage ;;
  esac
  shift 2 || usage
done
[[ -n "$key" && -n "$file" && -n "$db" ]] || usage
command -v age > /dev/null || die "age is not installed (sudo apt install age)"
[[ -r "$key" ]] || die "can't read the key file $key"
[[ -r "$file" ]] || die "can't read the backup $file"
[[ "$(head -c 21 "$file")" == "age-encryption.org/v1" ]] || die "$file is not an age-encrypted backup"

name_ok='^[a-z_][a-z0-9_]{0,62}$'
[[ "$db" =~ $name_ok ]] || die "the scratch database name must be lower-case letters, digits and _ (e.g. coralfanatics_restore_test)"
[[ -z "$compare" || "$compare" =~ $name_ok ]] || die "the --compare database name must be lower-case letters, digits and _"
case "$db" in
  "$LIVE_DB" | postgres | template0 | template1) die "refusing to restore into $db: use a new scratch database such as ${LIVE_DB}_restore_test" ;;
esac

# The backup's own table list (its table of contents), read first: a wrong key stops here.
mapfile -t expected < <(decrypt | pg pg_restore --list | awk '$4 == "TABLE" && $5 == "DATA" { print $6 "." $7 }' | sort)
[[ ${#expected[@]} -gt 0 ]] || die "the backup lists no tables: wrong key, or not a database backup"

# The scratch database must be empty: created here when missing, refused when it holds anything.
if [[ "$(sql postgres "SELECT count(*) FROM pg_database WHERE datname = '$db'")" == 0 ]]; then
  pg createdb -U "$DB_USER" "$db"
  echo "restore: created the scratch database $db"
fi
objects="$(sql "$db" "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f') AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'")"
[[ "$objects" == 0 ]] || die "refusing: $db already has $objects tables or other objects. Restore only into an empty scratch database (drop it first: dropdb $db)."

echo "restore: the backup holds ${#expected[@]} tables; restoring into $db"

# Decrypted straight into pg_restore: the plain dump never touches the disk.
decrypt | pg pg_restore --no-owner --no-privileges --exit-on-error -U "$DB_USER" -d "$db"

count_rows() {
  sql "$1" "SELECT table_schema || '.' || table_name,
    (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %I.%I', table_schema, table_name), false, true, '')))[1]::text
    FROM information_schema.tables WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema') ORDER BY 1"
}
declare -A restored=() other=()
while IFS=$'\t' read -r t n; do restored["$t"]="$n"; done < <(count_rows "$db")
if [[ -n "$compare" ]]; then
  while IFS=$'\t' read -r t n; do other["$t"]="$n"; done < <(count_rows "$compare")
fi

missing=0
if [[ -n "$compare" ]]; then
  printf '%-40s %12s %12s\n' "table" "restored" "$compare"
else
  printf '%-40s %12s\n' "table" "rows"
fi
for t in "${expected[@]}"; do
  if [[ -z "${restored[$t]+set}" ]]; then
    printf '%-40s %12s\n' "$t" "MISSING"
    missing=$((missing + 1))
  elif [[ -n "$compare" ]]; then
    note=""
    [[ "${restored[$t]}" == "${other[$t]:-}" ]] || note="  (differs: written since the backup?)"
    printf '%-40s %12s %12s%s\n' "$t" "${restored[$t]}" "${other[$t]:--}" "$note"
  else
    printf '%-40s %12s\n' "$t" "${restored[$t]}"
  fi
done
[[ "$missing" == 0 ]] || die "$missing tables in the backup are missing after the restore"
if [[ "${PG_LOCAL:-0}" == 1 ]]; then drop="dropdb -U $DB_USER $db"; else drop="docker compose -f $COMPOSE_FILE exec db dropdb -U $DB_USER $db"; fi
echo "restore: all ${#expected[@]} tables restored into $db. Check it, then remove it: $drop"
echo "restore: delete or unplug the key file now; it must not stay on the server."
