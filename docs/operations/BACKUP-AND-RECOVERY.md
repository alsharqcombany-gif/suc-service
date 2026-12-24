# Backup and disaster recovery

Written 2026-12-16 (production audit v4). Audience: whoever operates SUC Services in production.

## 1. Current state (verified 2026-12-16)

| Item | State |
|---|---|
| Supabase plan | **Free**, Nano compute (0.5 GB RAM, shared CPU), Frankfurt |
| Supabase automatic backups | **None.** The dashboard says "Free Plan does not include project backups." |
| Point-in-Time Recovery | Not available on Free (Pro add-on, $100/month for 7 days) |
| Storage files (photos, voice notes) | **Never covered by Supabase database backups** on any plan. Back them up separately (section 3.2). |
| Project pausing | Free projects are **paused after 1 week of inactivity**. Paid projects are not. |
| Independent copy | `scripts/backup/export-data.mjs`, **scheduled daily on the operator workstation** by a systemd user timer (section 3.1, tested 2026-12-16), and `.github/workflows/db-backup.yml` (needs two secrets) |
| Monitoring | Every backup run (local and GitHub) is recorded in `public.maintenance_job_runs` and shown in the Developer dashboard → System health → Backups (Unknown when none is recorded, Warning after 26 h, Critical after 48 h). |

Until the project is on Pro and the GitHub backup secrets are set, **the local scheduled export is the only backup.** It runs only while the workstation is on (a missed run is made at the next start).

## 2. Targets

| | Today (Free, manual export) | Recommended for go-live |
|---|---|---|
| RPO (data you may lose) | Time since the last manual export: unbounded | **≤ 24 h** (Pro daily backup plus a daily encrypted external `pg_dump`). Add PITR later (RPO ≈ minutes) if losing a working day is unacceptable. |
| RTO (time to be back) | ≥ 1 day (rebuild a project by hand) | **≤ 4 h**: restore Pro backup in place (≈ 15–60 min for this size), or new project + dump + storage mirror (≈ 2–4 h) |

The database is small (≈ 110 MB, 2026-12-16), so restores are fast. Most of the RTO is people and configuration (keys, environment variables, redeploy).

## 3. Backup layers

### 3.1 Daily logical export (works today, no database password)

```bash
cd "suc service"
node scripts/backup/export-data.mjs --storage            # writes ~/suc-backups/data-<UTC stamp>/
node scripts/backup/export-data.mjs --out /mnt/backup --keep 30
```

- Exports every public table and view (keyset-paged by primary key), Auth account metadata, and with `--storage` mirrors every Storage object (incremental: only new or changed files are downloaded).
- Re-reads every file and checks row counts and SHA-256 before reporting `OK`. Results go to `~/suc-backups/backup.log`. A failure exits with code 1 and, if `BACKUP_ALERT_WEBHOOK_URL` is set, posts an alert.
- Keeps the last 14 runs (`--keep N`). Folders are owner-only (0700/0600) because they contain personal data.
- **Never** put backups inside the git repository. The repository is public, and `db/backups/` is now git-ignored.
- The schema comes from `supabase/migrations/`, not from the export.
- Left out on purpose: password hashes (restored accounts must set a new password), the password hash and device token of a pending registration, and two tables whose rows expire (`registration_rate_limits`, `registration_handoffs`).
- A table that cannot be read no longer stops the run. Everything else and the files are saved, the log says `INCOMPLETE` with the table's name, and the run is recorded and alerted as failed until it is fixed.

#### The read-only backup account (`backup_reader`)

Without `BACKUP_DATABASE_URL` the export reads tables with the app's `SUPABASE_SECRET_KEY`. That key can change and delete everything, and it cannot read four history tables (`message_revisions`, `appeal_settings`, `work_report_evaluation_history`, `evaluation_ranking_changes`), so those runs are `INCOMPLETE`. Migration `20261223240000_backup_reader.sql` created an account that can only read what a restore needs. **In use on live since 2026-12-24 14:46 UTC** (first run: `OK`, 68 tables, 107,013 rows, 12,366 files, 37 s). To set it up again on another computer, or to change its password:

1. Make a long random password. In Supabase → SQL Editor: `ALTER ROLE backup_reader PASSWORD '…';`
2. Download the database certificate (Supabase → Database → Settings → SSL configuration) to a folder outside the repository.
3. In `.env.local` on the backup computer only (never in Vercel: the app does not use it):
   - `BACKUP_DATABASE_URL`: the **session pooler** URI (port 5432) with user `backup_reader.<project-ref>`
   - `BACKUP_DATABASE_CA`: the path of the certificate
4. `systemctl --user start suc-backup.service`; the log must say `OK`, not `INCOMPLETE`.

It needs migration `20261224170000_backup_reader_access.sql` (on live since 2026-12-24). Supabase does not let anyone grant this account the `auth` schema, so without the migration these steps end in `permission denied for schema auth`. It adds two read-only functions for the accounts (`backup_auth_users()`, `backup_auth_identities()`) that only `backup_reader` may call, and lets it read the list of stored files.

All tables, and the list of files, are then read at one moment in time, and `auth.identities` and the position of every number counter are saved too. The run needs about 80 database statements instead of about 5,400 and takes a few seconds plus the new files (measured on a test copy). The files themselves are still downloaded with the secret key, and the run is recorded with it.

Tested 2026-12-24 on the test copy with the real systemd service: with the app's key `INCOMPLETE` (the four tables); with `backup_reader` but without the migration `FAILED`; with both `OK` (68 tables, 106,969 rows, 12,366 files, 4 s).

To stop it: `ALTER ROLE backup_reader NOLOGIN;`

#### Local scheduled backup (installed 2026-12-16 on the operator workstation)

Unit files are in `scripts/backup/systemd/`. Install or reinstall:

```bash
cp scripts/backup/systemd/*.{service,timer} ~/.config/systemd/user/
systemctl --user daemon-reload && systemctl --user enable --now suc-backup.timer
systemctl --user list-timers suc-backup.timer        # next run
systemctl --user start suc-backup.service            # run now
journalctl --user -u suc-backup.service -n 50        # output of the last runs
loginctl enable-linger "$USER"                       # optional: also run while nobody is signed in
```

- Daily at 04:30 local time (+ up to 10 min random delay). `Persistent=true`: a run missed while the computer was off is made at the next start. In practice this has meant about 11:15 on working days, when the live database is busiest; leave the computer on overnight, or switch to the `backup_reader` route above, which is far lighter.
- One run at a time: a lock file (`~/suc-backups/.backup.lock`) makes a second run exit with `SKIPPED`; a lock left by a crashed run is taken over.
- Each run, succeeded or failed, is written to `~/suc-backups/backup.log` and recorded in the database (`record_backup_run`, job `backup-local`).
- A failed or incomplete run also shows a message on the desktop that stays until it is closed (`suc-backup-failed.service`, tested 2026-12-24 with an incomplete run and with an unreachable server). A run that never starts (computer off) is noticed by the Developer dashboard: warning after 26 h, critical after 48 h.
- Encryption: set `BACKUP_GPG_RECIPIENT` (a GPG public key id) in `.env.local`. After verification the data folder becomes `data-<stamp>.tar.gpg`, its packets are checked, and the plain folder is removed. Keep the private key **off this computer** (password manager + offline copy): without it the backups cannot be restored. Not enabled yet: no key has been chosen. The Storage mirror (`~/suc-backups/storage`) stays unencrypted on the owner-only folder; encrypt the disk or the off-site copy.

Tested 2026-12-16: run started by systemd succeeded (48 relations, 103,509 rows, 12,187 files, 192 s incremental, verified, recorded); a concurrent manual run exited `SKIPPED`; a forced failure (output path blocked) exited 1, logged `FAILED` and was recorded as `failed`.

A photo or recording deleted by the 90-day cleanup stays in the mirror for 90 more days (user decision 2026-12-24). With `BACKUP_EXPIRE_DELETED_FILES=true` the run then removes it here and in the off-device copy; without it the run only counts them (`deleted-files=` in the log). A file that disappeared for any other reason is never removed.

One copy on one laptop is not a backup: set up 3.1b.

### 3.1b Encrypted copy outside this computer (`scripts/backup/offsite.mjs`; needs setup)

After every good local backup the same run sends an encrypted copy to a storage bucket, using [restic](https://restic.net). Everything, names included, is encrypted on this computer first, so the provider holds only unreadable data. If the copy fails, the run is `INCOMPLETE`: desktop message, log, Developer dashboard. The local backup stays. The run also checks the copy, and reads back a different thirtieth of it every day.

Set up once:

1. Open a storage account with an S3 address (for example Backblaze B2, EU region), owned by the company. Make one **private** bucket, and a key that opens only that bucket.
2. Install restic 0.17 or later. Download the program and `SHA256SUMS` from its GitHub releases and compare the checksum.
3. Make the password: `(umask 077; openssl rand -base64 32 > ~/.config/suc/offsite.key)`. **Write it into the company's password manager and keep a paper copy. If it is lost, no off-device backup can ever be opened; if it exists only on this computer, the copy is useless when the computer is lost.**
4. In `.env.local` on this computer only (never Vercel, never git: the repository is public): `BACKUP_OFFSITE_REPOSITORY=s3:https://<endpoint>/<bucket>`, `BACKUP_OFFSITE_KEY_ID`, `BACKUP_OFFSITE_KEY`, `BACKUP_OFFSITE_PASSWORD_FILE`, and `BACKUP_RESTIC` if restic is not on the PATH.
5. `node scripts/backup/offsite.mjs init`, then `systemctl --user start suc-backup.service`. The log must say `OK … offsite=yes`.
6. Restore it once **on another computer**, with only the bucket key and the password from the password manager.

Restore, on any computer with this repository, restic and those settings:

```bash
node scripts/backup/offsite.mjs status                      # what is there
node scripts/backup/offsite.mjs verify                      # reads everything back
node scripts/backup/offsite.mjs restore --to ~/suc-restore  # newest backup, or --data <id>
node scripts/backup/restore.mjs --from ~/suc-restore/data-<stamp>   # then as in section 4
```

A backup older than the removal of some photo copies still restores completely, except those photos: add `--missing-files-ok`.

An unreachable provider is retried for about 15 minutes before the run fails.

### 3.2 Daily encrypted `pg_dump` in GitHub Actions (full fidelity; needs setup)

`.github/workflows/db-backup.yml` runs at 01:30 UTC. It dumps the `public` schema (structure and data) plus `auth.users`, `auth.identities`, `storage.buckets`, `storage.objects` and `cron.job` data, checks that the dumps list their key tables, encrypts them with `age`, and keeps them as a 30-day artifact. A failed run emails the repository owner.

Setup (one time):
1. On an offline, trusted machine: `age-keygen -o suc-backup.key`. Store `suc-backup.key` in the company password manager and on paper or a USB key in a safe. **Without it the backups cannot be decrypted.**
2. In GitHub → Settings → Secrets → Actions, add:
   - `BACKUP_AGE_RECIPIENT`: the `age1…` public key printed by `age-keygen`.
   - `SUPABASE_DB_URL`: Supabase → Connect → **Session pooler** URI (IPv4), including the database password.
3. Run the workflow once by hand (Actions → Database backup → Run workflow), then do a restore test (section 5).

Artifacts last 30 days. For longer retention, download a weekly artifact to the independent location from 3.1.

### 3.3 Supabase managed backups (after the Pro upgrade)

Pro keeps 7 daily backups and can restore in place from the dashboard (Database → Backups). These do **not** include Storage files, and they live inside the same provider: keep 3.1 and 3.2 running anyway.

### 3.4 Which migrations are applied

`supabase_migrations.schema_migrations` in the database holds one row per applied file (since 2026-12-23; the same table the Supabase CLI uses). To find files that were never applied, compare it with `supabase/migrations/`:

```sql
SELECT version, name FROM supabase_migrations.schema_migrations ORDER BY version DESC;
```

Every new migration ends, before its `COMMIT`, with its own row; `npm test` fails if it does not:

```sql
INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('<version>', '<name>') ON CONFLICT DO NOTHING;
```

## 4. Recovery procedures

Always restore into a **new or staging project first**. Never experiment on production.

| Incident | Procedure |
|---|---|
| Accidental bulk delete or update (Pro) | Restore the latest daily backup to a **new** project (Database → Backups → Restore to new project), copy the affected rows back with SQL, and keep production running. With PITR, pick the minute before the mistake. |
| Accidental bulk delete or update (Free) | Find the rows in the latest `~/suc-backups/data-*/tables/<table>.ndjson.gz` (`zcat … | jq`) and re-insert them with the service role. Insert child rows after their parents. |
| Failed migration | Every migration in `supabase/migrations/` states its rollback. Take a backup before each migration (3.1, or the dashboard on Pro). Apply additive changes first and destructive ones only after the app no longer uses the old shape. |
| Database corruption or a lost project | New Supabase project → apply `supabase/migrations/` in order (or `pg_restore` the `public.dump` from 3.2) → load data (`pg_restore --data-only` of 3.2, or the 3.1 NDJSON) → restore Storage (upload the mirror) → set the env vars → redeploy → users reset passwords if you restored from 3.1. |
| Compromised credentials | Rotate in this order: Supabase secret key (API Keys → roll), database password, `SUPABASE_DB_URL` secret, the Vercel env vars `SUPABASE_SECRET_KEY` / `AUDIT_*`; then sign out every session (Auth → Users, or `auth.admin.signOut` per user); review `audit_events` and Supabase Auth logs. |
| Storage loss | Upload `~/suc-backups/storage/<bucket>/…` back to the same paths (the database stores the paths). |
| Bad application deployment | Vercel → Deployments → promote the previous deployment (instant). Database changes stay compatible because migrations are additive first. |
| Supabase outage | Nothing to restore. Watch https://status.supabase.com and communicate. The developer runbook and backups live outside Supabase (this repository and `~/suc-backups`). |

### Restore from the daily export (3.1)

`scripts/backup/restore.mjs` refuses the app's own project, a database that already has accounts, and a backup with a changed or missing file. Tables are loaded in one transaction and undone completely if a count or a foreign key does not match.

```bash
# 0. An encrypted backup first: gpg --decrypt data-<stamp>.tar.gpg | tar -x -C ~/suc-backups
node scripts/backup/restore.mjs --from ~/suc-backups/data-<stamp>              # 1. check only, writes nothing
# 2. New Supabase project: apply every file of supabase/migrations in order (this also makes the buckets and scheduled jobs)
export RESTORE_DATABASE_URL='…'  RESTORE_DATABASE_CA='…'                      # 3. NEW project, user postgres, session pooler
node scripts/backup/restore.mjs --from ~/suc-backups/data-<stamp> --database
export RESTORE_SUPABASE_URL='…'  RESTORE_SECRET_KEY='…'                       # 4. NEW project
node scripts/backup/restore.mjs --from ~/suc-backups/data-<stamp> --files      #    safe to run again: it continues
```

5. Set the environment variables of the new project in Vercel, redeploy, then give people a way to set a new password. Accounts that have only a phone number cannot use the e-mail reset: the Admin sets theirs.

## 5. Restore test (do it monthly; a backup that was never restored is a guess)

1. Create a temporary Supabase project (Free is fine for a test).
2. Restore the daily export (above), or `pg_restore` the decrypted `public.dump` (`age -d -i suc-backup.key …`, `tar xf …`).
3. Compare row counts with the `manifest.json` of the same backup.
4. Point a local `next dev` at it (`.env.local` of the test project only) and open the Admin dashboard.
5. Record the date, the backup used, the duration (that is your measured RTO) and the result here, then delete the test project.

| Date | Backup | Result | Duration |
|---|---|---|---|
| 2026-12-24 | `snapshot-20261224T135734Z` (106,967 rows, 12,366 files) | **Restored into an isolated Supabase copy built from live's 105 migrations: 0 rows differ, 173 foreign keys valid, 0 files missing, 200 of 200 sampled checksums equal.** The seven pending migrations were then applied, re-run and rolled back on it without changing a row. | 6 s database, 2 min 41 s files, plus the project setup |
| 2026-12-24 | `snapshot-20261224T124750Z` (106,961 rows, 12,366 files) | **Restored into an isolated Supabase copy (database and files) and compared row by row: 0 differences, 0 files missing, 200 of 200 sampled checksums equal.** All 116 pages of the eight roles opened on it without an error. | about 5 min plus the project setup |
| 2026-12-23 | `data-20261223T171254Z` (106,573 rows, 12,347 files, 209 MB) | **Restored into an empty local PostgreSQL 17** built from all 105 migrations: 64 tables, 106,561 rows (the other 12 belong to a view), 173 foreign keys without a missing row. Exported again as `backup_reader` and restored into a second empty database: every table identical except the two that hold withheld secrets; counters identical. Files uploaded to a local stand-in for Storage with the real bucket limits and read back identical. **Not yet done in a second Supabase project**, so Supabase sign-in, the real Storage service and the network time are untested. | 4 s database, 8 s files (local) |
| 2026-12-16 | `data-20261216T113747Z` (systemd run) | Integrity verified; recorded in the database. **Not restored into a second project.** | n/a |
| 2026-12-16 | `data-20261216T091057Z` logical export (103,241 rows, 12,187 files, 201 MB) | Integrity verified (counts and SHA-256 re-read). **Not yet restored into a second project: no second project exists.** | n/a |
