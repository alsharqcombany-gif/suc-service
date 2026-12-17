# Data retention

Written 2026-12-16. Audience: the operator and whoever decides business rules. Each job runs in the database (`pg_cron`) and appears in Developer dashboard → System health → Scheduled jobs.

## In force

| Data | Kept | Job (UTC) | How |
|---|---|---|---|
| Raw GPS points (`location_reports`) and derived tracking events (`tracking_events`) | **30 days** (`retention_settings.gps_history`, user decision 2026-12-16) | `suc-gps-retention` 02:45 | `purge_gps_history()`: batches of 5,000 rows, commit per batch, advisory lock (no overlap), run log in `maintenance_job_runs`. Trips, addresses, times, purposes, odometer and links are **never** deleted: the movement history still lists every trip and says the detailed route expired. |
| Audit log (`audit_events`) | 90 days | `suc-audit-retention` 03:00 | `purge_expired_audit_events()` |
| Registration hand-off records | per `purge_registration_handoffs()` | `suc-registration-handoff-retention` 03:15 | existing |
| pg_cron run history (`cron.job_run_details`) | 7 days | `suc-cron-log-retention` 03:30 | ~1,440 rows a day from the per-minute delay monitor |
| Daily size snapshots (`system_metric_snapshots`) | 400 days | `suc-metric-snapshot` 00:05 | one row a day, for growth charts |
| Local backups (`~/suc-backups/data-*`) | last 14 runs | local systemd timer 04:30 | `export-data.mjs --keep 14` |
| GitHub backup artifacts | 30 days | `db-backup.yml` 01:30 | artifact retention |

To change the GPS period: `update public.retention_settings set days = 60, updated_at = now() where key = 'gps_history';` (1–3650). The app reads the value (cached 10 min); the next nightly run applies it.

Removed: the app used to call `purge_tracking_history(90)` on 2 % of GPS uploads (an unbatched delete on the request path). The nightly job replaces it. The SQL function remains, unused.

## Not purged (needs a business decision)

These grow slowly today (2026-12-16: 26 notifications, 19 support tickets, 32 messages, 152 read marks, 148 acknowledgements). No period has been decided, so nothing deletes them:

- Direct notifications (`notifications`); the feed only shows the last `MESSAGE_WINDOW_DAYS`.
- Read marks and acknowledgements (`notification_item_reads`, `notification_item_acks`): keys of items that are no longer shown could be purged after the feed window plus a margin.
- Support tickets and messages, and Communications messages: usually kept for the life of the business or a legal period.
- Photos and voice notes in Storage (largest growth: `worker-work-photos` ≈ 201 MB for 12,160 files).
- Communications images and voice messages (`communication-attachments`, since 2026-12-17, up to 5 MB each): kept with their message; no period decided.

Recommendation: decide a period per category (for example read marks 90 days, closed support tickets 2 years, photos tied to the retention of their report) and add a job like `purge_gps_history` for each.
