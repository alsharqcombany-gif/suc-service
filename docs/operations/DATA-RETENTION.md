# Data retention

Written 2026-12-16. Audience: the operator and whoever decides business rules. Each job runs in the database (`pg_cron`), except image retention (Vercel Cron, see the table), and appears in Developer dashboard → System health → Scheduled jobs.

## In force

| Data | Kept | Job (UTC) | How |
|---|---|---|---|
| Raw GPS points (`location_reports`) and derived tracking events (`tracking_events`) | **30 days** (`retention_settings.gps_history`, user decision 2026-12-16) | `suc-gps-retention` 02:45 | `purge_gps_history()`: batches of 5,000 rows, commit per batch, advisory lock (no overlap), run log in `maintenance_job_runs`. Trips, addresses, times, purposes, odometer and links are **never** deleted: the movement history still lists every trip and says the detailed route expired. Confirmed again 2026-12-19 ("location data of completed trips deleted after 30 days"): every point is at least as old as its trip's end, so a completed trip's route is gone 30 days after it ended at the latest. |
| Uploaded image files: maintenance photos, worker/car-wash task photos, support ticket images, Communications images (Storage buckets `maintenance-photos`, `worker-work-photos`, `support-attachments`, `communication-attachments`) | **90 days** after upload (`retention_settings.uploaded_images`, user decision 2026-12-19) | Vercel Cron 02:15 → `GET /api/cron/image-retention` | Runs in the app because only the Storage API can delete files (`src/features/retention/images.ts`). The database lists expired files (`image_retention_candidates`) and records each deleted one in `purged_images`; batches of 500, 45 s per run, the rest continues the next day. The **records stay** (a task still shows it had photos; the page shows a placeholder). Run log in `maintenance_job_runs` (job `image_retention`), Developer dashboard → System health → Image retention. Needs the `CRON_SECRET` env var (≥ 16 chars) in the hosting provider; without it the route answers 503 and nothing is deleted. Voice notes are not images and are not purged. |
| Audit log (`audit_events`) | 90 days | `suc-audit-retention` 03:00 | `purge_expired_audit_events()` |
| Registration hand-off records | per `purge_registration_handoffs()` | `suc-registration-handoff-retention` 03:15 | existing |
| pg_cron run history (`cron.job_run_details`) | 7 days | `suc-cron-log-retention` 03:30 | ~1,440 rows a day from the per-minute delay monitor |
| Daily size snapshots (`system_metric_snapshots`) | 400 days | `suc-metric-snapshot` 00:05 | one row a day, for growth charts |
| Local backups (`~/suc-backups/data-*`) | last 14 runs | local systemd timer 04:30 | `export-data.mjs --keep 14` |
| GitHub backup artifacts | 30 days | `db-backup.yml` 01:30 | artifact retention |

To change the image period: `update public.retention_settings set days = 120, updated_at = now() where key = 'uploaded_images';` (applies on the next run). Deleted files cannot be restored except from a Storage backup (`export-data.mjs --storage`).

To change the GPS period: `update public.retention_settings set days = 60, updated_at = now() where key = 'gps_history';` (1–3650). The app reads the value (cached 10 min); the next nightly run applies it.

Removed: the app used to call `purge_tracking_history(90)` on 2 % of GPS uploads (an unbatched delete on the request path). The nightly job replaces it. The SQL function remains, unused.

## Not purged (needs a business decision)

These grow slowly today (2026-12-16: 26 notifications, 19 support tickets, 32 messages, 152 read marks, 148 acknowledgements). No period has been decided, so nothing deletes them:

- Direct notifications (`notifications`); the feed only shows the last `MESSAGE_WINDOW_DAYS`.
- Read marks and acknowledgements (`notification_item_reads`, `notification_item_acks`): keys of items that are no longer shown could be purged after the feed window plus a margin.
- Support tickets and messages, and Communications messages: usually kept for the life of the business or a legal period.
- Voice notes in Storage (`worker-work-voice`, Communications voice messages). Images are purged after 90 days (above).

Recommendation: decide a period per category (for example read marks 90 days, closed support tickets 2 years, photos tied to the retention of their report) and add a job like `purge_gps_history` for each.
