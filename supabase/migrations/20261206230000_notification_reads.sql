-- Real operational notifications: read state for tracking alerts.
--
-- Requested by the user on 2026-12-06: the operational notifications on the
-- Admin notifications page were static prototype examples. They now come from
-- live data: field-tracking alerts in `tracking_events` (signal lost, route
-- deviation, long stop, location permission denied, GPS off, and their
-- recoveries) plus rows addressed to the user in `notifications`. Alerts are
-- shared events, so each reader's "read" mark is stored here; rows in
-- `notifications` keep using their own `read_at`.
--
-- Server-only like the other operational tables: RLS forced, no grants to
-- anon/authenticated; the app checks `tracking:manage` and writes with the
-- service role. A mark disappears with its event (90-day tracking retention).
--
-- Safe to re-run. Requires 20261206130000.
-- Rollback: DROP TABLE public.notification_reads;

BEGIN;

CREATE TABLE IF NOT EXISTS public.notification_reads (
  user_id   uuid        NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  event_id  bigint      NOT NULL REFERENCES public.tracking_events (id) ON DELETE CASCADE,
  read_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, event_id)
);
CREATE INDEX IF NOT EXISTS notification_reads_event_idx ON public.notification_reads (event_id);

-- The feed lists recent alerts of a few kinds, newest first.
CREATE INDEX IF NOT EXISTS tracking_events_alert_idx ON public.tracking_events (occurred_at DESC)
  WHERE kind IN ('signal_lost', 'signal_restored', 'route_deviation', 'route_resumed', 'long_stop', 'permission_denied', 'gps_off');

ALTER TABLE public.notification_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_reads FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.notification_reads FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.notification_reads TO service_role;

COMMIT;
