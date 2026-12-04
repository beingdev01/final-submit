#!/usr/bin/env bash
# Back up the Final Submit database and prove the dump restores.
#
#   scripts/backup-db.sh backup [db]     dump <db> (default final_submit) to
#                                        ~/final-submit/backups/<db>-<UTC time>.dump
#   scripts/backup-db.sh verify <dump>   restore it into a scratch database exactly as
#                                        a real restore would (owner and role), compare
#                                        row counts, drop the scratch DB
#   scripts/backup-db.sh prune [keep]    keep the newest <keep> dumps (default 14)
#
# pg_dump/pg_restore run INSIDE the project's own container (final-submit-pg),
# so the client matches the server (17) and no password is needed or printed
# (local socket, superuser). Read-only for the source database: safe while the
# app runs. Never touches any other container. See deploy/BACKUP.md.
set -euo pipefail

CONTAINER=final-submit-pg
PGUSER_IN=postgres
# The role that owns the app's objects (as in a real restore, deploy/BACKUP.md).
APP_ROLE="${APP_ROLE:-final_submit}"
DIR="${BACKUP_DIR:-$HOME/final-submit/backups}"
SCRATCH=final_submit_restore_check

die() { echo "FATAL: $*" >&2; exit 1; }
psql_in() { docker exec -i "$CONTAINER" psql -U "$PGUSER_IN" -v ON_ERROR_STOP=1 -X -At "$@"; }
valid_db() { [[ "$1" =~ ^[a-z_][a-z0-9_]*$ ]] || die "bad database name: $1"; }

# One line per table: "<table> <rows>" (exact counts; the tables are small).
counts() {
  local db="$1"
  local tables
  tables="$(psql_in -d "$db" -c "select tablename from pg_tables where schemaname = 'public' order by 1")"
  for t in $tables; do
    printf '%s %s\n' "$t" "$(psql_in -d "$db" -c "select count(*) from \"$t\"")"
  done
}

# Rows per table INSIDE a dump, from its own COPY blocks: the dump's single
# snapshot, so a live app writing meanwhile cannot make the numbers disagree.
dump_counts() {
  docker exec -i "$CONTAINER" pg_restore --data-only -f - < "$1" | awk '
    inblk && $0 == "\\." { print t, n; inblk = 0; next }
    inblk { n++; next }
    /^COPY public\./ { t = $2; sub(/^public\./, "", t); gsub(/"/, "", t); n = 0; inblk = 1 }'
}

cmd="${1:-}"
case "$cmd" in
  backup)
    db="${2:-final_submit}"
    valid_db "$db"
    mkdir -p "$DIR"
    chmod 700 "$DIR"
    stamp="$(date -u +%Y%m%d-%H%M%SZ)"
    out="$DIR/$db-$stamp.dump"
    umask 077
    start=$EPOCHREALTIME
    docker exec "$CONTAINER" pg_dump -U "$PGUSER_IN" -d "$db" --format=custom --compress=9 --no-owner > "$out.part"
    mv "$out.part" "$out"
    # What the dump holds, table by table (also what `verify` must get back).
    dump_counts "$out" | LC_ALL=C sort > "$out.counts"
    secs=$(awk -v a="$start" -v b="$EPOCHREALTIME" 'BEGIN { print b - a }')
    echo "dump     $out"
    echo "size     $(du -h "$out" | cut -f1)  ($(stat -c %s "$out") bytes, mode $(stat -c %a "$out"))"
    echo "sha256   $(sha256sum "$out" | cut -d' ' -f1)"
    echo "tables   $(wc -l < "$out.counts")   rows $(awk '{s+=$2} END {print s}' "$out.counts")"
    printf 'took     %.1f s\n' "$secs"
    ;;

  verify)
    dump="${2:-}"
    [[ -f "$dump" ]] || die "no such dump: $dump"
    dump_counts "$dump" | LC_ALL=C sort > "$dump.counts"
    psql_in -d postgres -c "set client_min_messages = warning" -c "drop database if exists $SCRATCH" > /dev/null
    psql_in -d postgres -c "create database $SCRATCH owner $APP_ROLE" > /dev/null
    trap 'psql_in -d postgres -c "drop database if exists '"$SCRATCH"'" > /dev/null' EXIT
    start=$EPOCHREALTIME
    docker exec -i "$CONTAINER" pg_restore -U "$PGUSER_IN" -d "$SCRATCH" --no-owner --role="$APP_ROLE" --exit-on-error < "$dump"
    secs=$(awk -v a="$start" -v b="$EPOCHREALTIME" 'BEGIN { print b - a }')
    counts "$SCRATCH" | LC_ALL=C sort > "$dump.restored"
    printf 'restored into %s in %.1f s\n' "$SCRATCH" "$secs"
    printf '%-22s %10s %10s\n' table in-dump restored
    LC_ALL=C join "$dump.counts" "$dump.restored" | awk '{ printf "%-22s %10s %10s%s\n", $1, $2, $3, ($2==$3 ? "" : "   DIFFERENT") }'
    if diff -q "$dump.counts" "$dump.restored" > /dev/null; then
      echo "OK: every table restored with the same row count"
    else
      echo "DIFFERENT: the restored database does not hold what the dump holds"; exit 1
    fi
    rec="$(psql_in -d "$SCRATCH" -c 'select count(*) || '"' submissions, newest receipt seq '"' || coalesce(max("receiptSeq")::text, '"'none'"') from "Submission"')"
    echo "check    $rec"
    rm -f "$dump.restored"
    ;;

  prune)
    keep="${2:-14}"
    [[ "$keep" =~ ^[0-9]+$ ]] || die "keep must be a number"
    shopt -s nullglob
    dumps=("$DIR"/*.dump)
    if (( ${#dumps[@]} > keep )); then
      ls -1t "${dumps[@]}" | tail -n +"$((keep + 1))" | while read -r f; do rm -f "$f" "$f.counts"; echo "removed $f"; done
    fi
    echo "kept $(( ${#dumps[@]} < keep ? ${#dumps[@]} : keep )) dump(s) in $DIR"
    ;;

  *)
    sed -n '2,14p' "$0"
    exit 2
    ;;
esac
