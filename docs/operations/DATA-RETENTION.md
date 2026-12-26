# Data retention

Written 2026-12-16. Audience: the operator and whoever decides business rules. Each job runs in the database (`pg_cron`), except the file cleanup and the account erasure (Vercel Cron, see the table), and appears in Developer dashboard → Data and job details → Automatic jobs.

## In force

| Data | Kept | Job (UTC) | How |
|---|---|---|---|
| Raw GPS points (`location_reports`) and derived tracking events (`tracking_events`) | **30 days** (`retention_settings.gps_history`, user decision 2026-12-16) | `suc-gps-retention` 02:45 | `purge_gps_history()`: batches of 5,000 rows, commit per batch, advisory lock (no overlap), run log in `maintenance_job_runs`. Trips, addresses, times, purposes, odometer and links are **never** deleted: the movement history still lists every trip and says the detailed route expired. Confirmed again 2026-12-19 ("location data of completed trips deleted after 30 days"): every point is at least as old as its trip's end, so a completed trip's route is gone 30 days after it ended at the latest. |
| Photo files: maintenance photos, task and fault photos, support ticket images, Communications images | **90 days** after the file's real upload (`retention_settings.uploaded_images`, user decisions 2026-12-19 and 2026-12-24) | Vercel Cron 04:15 → `GET /api/cron/file-retention`; switch `IMAGE_RETENTION_ENABLED` | See "Photo and voice files" below. **Off** until the user approves. |
| Voice recording files: task descriptions and notes, pause reasons, fault reports, Communications voice messages | **90 days** after the file's real upload (`retention_settings.uploaded_voice`, user decisions 2026-12-22 and 2026-12-24) | the same run; switch `VOICE_RETENTION_ENABLED` | The same. **Off** until the user approves. |
| Personal data of an account scheduled for deletion | **30 days** after the Admin schedules it (user decision 2026-12-22) | Vercel Cron 04:45 → `GET /api/cron/account-erasure`; switch `ACCOUNT_ERASURE_ENABLED` | `src/features/accounts/purge.ts`: removes the profile picture, then `account_purge()` erases the sign-in, name, phone, ID, address, notes and notifications in one transaction. Work, trips and money records stay, shown as "حساب محذوف" (migration `20261224200000_erased_account_name.sql`). Restoring is possible until then. While the switch is off the run only counts the due accounts. Bank SMS texts of a Supervisor are kept as financial records. |
| Audit log (`audit_events`) | 90 days | `suc-audit-retention` 03:00 | `purge_expired_audit_events()` |
| Registration hand-off records | per `purge_registration_handoffs()` | `suc-registration-handoff-retention` 03:15 | existing |
| pg_cron run history (`cron.job_run_details`) | 7 days | `suc-cron-log-retention` 03:30 | ~1,440 rows a day from the per-minute delay monitor |
| Daily size snapshots (`system_metric_snapshots`) | 400 days | `suc-metric-snapshot` 00:05 | one row a day, for growth charts |
| Local backups (`~/suc-backups/data-*`) | last 14 runs | local systemd timer 04:30 | `export-data.mjs --keep 14` |
| Encrypted off-device copy: tables | 30 daily, 12 weekly, 24 monthly | daily, with the local backup | `scripts/backup/offsite.mjs` (once set up) |
| Backup copies of photos and recordings that the cleanup deleted | 90 days after that deletion | same run | `BACKUP_EXPIRE_DELETED_FILES`, **off** until approved; only counted |
| GitHub backup artifacts | 30 days | `db-backup.yml` 01:30 | artifact retention |

To change the photo period (`uploaded_voice` for recordings): `update public.retention_settings set days = 120, updated_at = now() where key = 'uploaded_images';` (applies on the next run). Deleted files cannot be restored except from a Storage backup (`export-data.mjs --storage`).

To change the GPS period: `update public.retention_settings set days = 60, updated_at = now() where key = 'gps_history';` (1–3650). The app reads the value (cached 10 min); the next nightly run applies it.

Removed: the app used to call `purge_tracking_history(90)` on 2 % of GPS uploads (an unbatched delete on the request path). The nightly job replaces it. The SQL function remains, unused.

## Photo and voice files (2026-12-24)

Migration `20261224220000_file_retention.sql`, code `src/features/retention/files.ts`, route `src/app/api/cron/file-retention`.

- **Age**: the file's own upload time in Storage (`storage.objects.created_at`), never the date in a record. The job it replaces read the record's date and would have taken 1,844 photos nine days after their upload.
- **Only files that a photo or voice record points to.** Never: bank invoices, profile pictures, task type pictures, files no record points to (on live 63: 21 maintenance, 42 task; `storage-orphans.sql` lists them), and any row of any table.
- **Order**: the database writes the chosen files into `file_deletions`, the app deletes them through the Storage API, the database marks only those that are really gone. A run that stops half-way is finished by the next one. 500 files at a time, 45 s per run.
- **After deletion** the task, card, message or pause request stays complete: photo counts as recorded, and a line saying the file is no longer available.
- **Switches** (Vercel environment variables): `CRON_SECRET` lets the jobs run and count; each `…_ENABLED=true` turns one kind of deletion on. Anything else keeps every file. After changing a variable, redeploy.
- **See what would go**: `curl -H "Authorization: Bearer $CRON_SECRET" "https://<app>/api/cron/file-retention?preview=1"`, or in SQL `select * from file_retention_list('photo')` (or `'voice'`; a later date as second argument shows what is due by then). Both only read.
- **Monitoring**: Developer dashboard → Health checks → "Photo and recording deletion after 90 days" and "Closed account erasure after 30 days": "Not started yet" before the first run, warning after a failed run or 48 h without a good one. A failed run also answers 500 in the Vercel log.
- **Old versions are harmless**: the migration makes `image_retention_candidates()` return nothing, so the version deployed before it (`da9f086`) cannot delete photos even with `CRON_SECRET` set. Until the migration is applied, **do not set `CRON_SECRET`**.

**State on live, 2026-12-24:** the migration is not applied and `CRON_SECRET` is not set; nothing has ever been deleted. First due dates: 2027-03-06 (one maintenance photo), 2027-03-15 (12,118 task photos, 196.5 MB), 2027-03-21 (two recordings).

## Not purged (needs a business decision)

These grow slowly today (2026-12-16: 26 notifications, 19 support tickets, 32 messages, 152 read marks, 148 acknowledgements). No period has been decided, so nothing deletes them:

- Direct notifications (`notifications`); the feed only shows the last `MESSAGE_WINDOW_DAYS`.
- Read marks and acknowledgements (`notification_item_reads`, `notification_item_acks`): keys of items that are no longer shown could be purged after the feed window plus a margin.
- Support tickets and messages, and Communications messages: usually kept for the life of the business or a legal period.
- Files in Storage that no record points to (63 on live, 2026-12-24).
- Copies of deleted files in the backups, until `BACKUP_EXPIRE_DELETED_FILES=true` is set on the backup computer: then they go 90 days after the live system deleted them (user decision 2026-12-24). Files that disappeared for any other reason are always kept there.

Recommendation: decide a period per category (for example read marks 90 days, closed support tickets 2 years, photos tied to the retention of their report) and add a job like `purge_gps_history` for each.
