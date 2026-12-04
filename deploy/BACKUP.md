# Database backup and restore

The live database is `final_submit` in the Docker container `final-submit-pg`
(Postgres 17, bound to 127.0.0.1:5433). Everything in it is demo data: sandboxes,
fictional field values, sample documents, HMACs of session tokens and OTPs (never
the tokens themselves). It is still treated as private: dumps are mode 600 in a
mode 700 folder, gitignored, and never leave the VM except by the copy step below.

## Back up (safe while the app runs)

```bash
cd ~/final-submit
scripts/backup-db.sh backup            # final_submit -> backups/final_submit-<UTC>.dump
```

- `pg_dump --format=custom` runs **inside** `final-submit-pg`: the client version matches
  the server (17), it uses the container's local socket (no password is needed or printed),
  and it only reads. A dump is one consistent snapshot, so a submit that is half-way through
  is either fully in it or not at all.
- Output: `~/final-submit/backups/final_submit-YYYYMMDD-HHMMSSZ.dump` plus `.counts`
  (rows per table inside the dump, read from the dump itself, so a live app writing
  meanwhile cannot make `verify` disagree).
- Measured on 4 Dec 2026: 300 KB, 15 tables, 3,628 rows, 1.7 s.

## Prove a dump restores

```bash
scripts/backup-db.sh verify backups/final_submit-<UTC>.dump
```

Creates the scratch database `final_submit_restore_check` in the same container, owned by
`final_submit`, and `pg_restore`s into it with the same flags as a real restore (below,
`--no-owner --role=final_submit --exit-on-error`), compares every table's row count with
what the dump itself holds, prints the newest receipt number as a spot check, and drops the scratch
database (also on failure). It never touches `final_submit`.

## Keep a few, copy one off the box

```bash
scripts/backup-db.sh prune 14          # keep the newest 14 dumps
# From the laptop (the VM disk is a single point of failure):
scp ubuntu@<vm>:final-submit/backups/final_submit-<UTC>.dump ~/backups/
```

Suggested rhythm during judging week (7–13 Dec): one dump each morning with the daily
`/healthz` check, `verify` it, `prune 14`, copy the newest off the box.

## Restore for real (only if the live data is lost)

1. Stop the app (root): `sudo systemctl stop final-submit`.
2. Recreate the database from the dump, owned by the app's role `final_submit` again
   (`--no-owner` plus `--role`):
   ```bash
   docker exec final-submit-pg psql -U postgres -c "drop database final_submit"
   docker exec final-submit-pg psql -U postgres -c "create database final_submit owner final_submit"
   docker exec -i final-submit-pg pg_restore -U postgres -d final_submit --no-owner --role=final_submit --exit-on-error < backups/final_submit-<UTC>.dump
   ```
3. `npx prisma migrate deploy` (no-op if the dump is from the same build), then
   `sudo systemctl start final-submit` and check `/healthz`.

Practise step 2 only against a scratch name (that is what `verify` does).
