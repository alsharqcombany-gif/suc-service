# Load test plan (prepared, not executed)

Written 2026-12-16. Status: **NOT TESTED.** The 50 / 100 / 300 concurrent-user tests are deferred by decision; nothing here has been run against any environment.

## Rules

- Never against production. Use a separate Supabase project (staging) on the **same compute size and plan** as production, with the same migrations, and a Vercel preview deployment pointed at it.
- Representative data: copy production data into staging from the latest verified backup (`scripts/backup/export-data.mjs` output, loaded per BACKUP-AND-RECOVERY.md §4), or seed the same volumes: ~280 accounts, 12 branches, 130 vehicles, ~3,800 trips, ~560 cards, 30 days of GPS points.
- Synthetic accounts only (staging Auth). Same 10-attempts/15-min login throttle: create one account per virtual user, sign each in once, and reuse the session.

## Scenarios (per level: 50, 100, 300 concurrent users)

| Mix | Behaviour per virtual user |
|---|---|
| 60 % field (worker, driver) | Every page load runs the notification pulse (every 30 s, shared across tabs since 2026-12-16), GPS upload every 30 s while on a trip, open/close a work report with one photo every 10 min |
| 25 % supervisor / follow-up | Dashboard, vehicles, trips (live tracking refresh every 15 s), notifications |
| 15 % admin | Branches, reports, trips, support, vault |

Ramp 0 → target over 5 min, hold 20 min, ramp down 2 min. Tool: k6 or Artillery for HTTP (Server Actions replayed with captured `next-action` ids), plus 10–20 Playwright browsers for real-page timings.

## Measure (separately, as the audit requires)

- Browser: p50/p95/p99 TTFB of `fetchNotificationPulse`, `fetchLiveTracking`, page documents; error rate.
- App server (Vercel): function duration, cold starts, 5xx.
- Database (Supabase dashboard → Observability, and `developer_system_metrics()` every minute): CPU, **Disk I/O budget**, memory, connections (`pg_stat_activity`), cache hit ratio, slow queries (`pg_stat_statements`).
- Auth: token-refresh rate against the 150 / 5 min per IP limit (all Vercel traffic shares few IPs).
- Egress per service (Supabase Usage page), so the result can be converted into a monthly cost.

## Pass criteria (proposed)

p95 pulse < 800 ms and page TTFB < 1.5 s at 100 users; error rate < 0.5 %; Disk I/O budget not exhausted during the 20-min hold; connections < 70 % of the limit; no Auth 429 responses.

## Before running

1. Staging project created on the target plan and compute.
2. Data loaded and verified against a backup manifest.
3. Production untouched: confirm the preview deployment's env vars point at staging.
4. Record the results here, per level, with the date and the exact commit.
