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
- Limits: no password hashes (Supabase's admin API never returns them), so restored accounts must reset their passwords. The schema comes from `supabase/migrations/`, not from the export. Ephemeral throttle counters (`registration_rate_limits`) are skipped.

#### Local scheduled backup (installed 2026-12-16 on the operator workstation)

Unit files are in `scripts/backup/systemd/`. Install or reinstall:

```bash
cp scripts/backup/systemd/suc-backup.{service,timer} ~/.config/systemd/user/
systemctl --user daemon-reload && systemctl --user enable --now suc-backup.timer
systemctl --user list-timers suc-backup.timer        # next run
systemctl --user start suc-backup.service            # run now
journalctl --user -u suc-backup.service -n 50        # output of the last runs
loginctl enable-linger "$USER"                       # optional: also run while nobody is signed in
```

- Daily at 04:30 local time (+ up to 10 min random delay). `Persistent=true`: a run missed while the computer was off is made at the next start.
- One run at a time: a lock file (`~/suc-backups/.backup.lock`) makes a second run exit with `SKIPPED`; a lock left by a crashed run is taken over.
- Each run, succeeded or failed, is written to `~/suc-backups/backup.log` and recorded in the database (`record_backup_run`, job `backup-local`).
- Encryption: set `BACKUP_GPG_RECIPIENT` (a GPG public key id) in `.env.local`. After verification the data folder becomes `data-<stamp>.tar.gpg`, its packets are checked, and the plain folder is removed. Keep the private key **off this computer** (password manager + offline copy): without it the backups cannot be restored. Not enabled yet: no key has been chosen. The Storage mirror (`~/suc-backups/storage`) stays unencrypted on the owner-only folder; encrypt the disk or the off-site copy.

Tested 2026-12-16: run started by systemd succeeded (48 relations, 103,509 rows, 12,187 files, 192 s incremental, verified, recorded); a concurrent manual run exited `SKIPPED`; a forced failure (output path blocked) exited 1, logged `FAILED` and was recorded as `failed`.

Then copy `~/suc-backups` to a **second, independent location** (an external disk, or company cloud storage with versioning). One copy on one laptop is not a backup.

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

## 5. Restore test (do it monthly; a backup that was never restored is a guess)

1. Create a temporary Supabase project (Free is fine for a test).
2. `pg_restore` the decrypted `public.dump` into it (`age -d -i suc-backup.key …`, `tar xf …`), or apply the migrations and load the NDJSON export.
3. Compare row counts with the `manifest.json` of the same backup.
4. Point a local `next dev` at it (`.env.local` of the test project only) and open the Admin dashboard.
5. Record the date, the backup used, the duration (that is your measured RTO) and the result here, then delete the test project.

| Date | Backup | Result | Duration |
|---|---|---|---|
| 2026-12-16 | `data-20261216T113747Z` (systemd run) | Integrity verified; recorded in the database. **Not restored into a second project.** | n/a |
| 2026-12-16 | `data-20261216T091057Z` logical export (103,241 rows, 12,187 files, 201 MB) | Integrity verified (counts and SHA-256 re-read). **Not yet restored into a second project: no second project exists.** | n/a |
