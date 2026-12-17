-- "Latest activity" cards read page by page (Admin and Follow-up dashboards), 2026-12-17.
--
-- Before: each dashboard load (and each 2-minute auto refresh) read the newest 500 card events of
-- the last 90 days and filtered them in the app. Now the app asks for one page at a time (6 rows,
-- newest first, keyset on (created_at, id)) with the branch and period filtered in the database.
-- The only event index was (card_id, created_at DESC), which cannot serve "newest first across all
-- cards", so every page sorted the whole period. This index lets each page read just the next rows.
--
-- Additive only: no data or permission changes. Undo:
--   DROP INDEX IF EXISTS public.maintenance_card_events_recent_idx;

CREATE INDEX IF NOT EXISTS maintenance_card_events_recent_idx
  ON public.maintenance_card_events (created_at DESC, id DESC);
