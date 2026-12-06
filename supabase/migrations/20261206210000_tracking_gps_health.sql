-- GPS signal health for field tracking.
--
-- Requested by the user on 2026-12-06: "GPS signal lost" was raised for a
-- Maintenance Supervisor standing still with a working GPS, because a quiet
-- device (no new position while still) looked like a lost signal. The device
-- now sends a heartbeat with the age of its last valid fix and its failed fix
-- attempts; the server stores them apart from the last point and the last
-- movement:
--   last_fix_at            last valid GPS fix (unchanged coordinates still count)
--   last_fix_accuracy_m    its accuracy
--   last_moved_at          last time the coordinates moved beyond the stop radius
--   last_location_error    latest failure: timeout, unavailable, low_accuracy
--   last_location_error_at when it was reported
--   failed_fix_attempts    consecutive failed attempts since the last valid fix
-- `last_seen_at` (existing) is the heartbeat: no heartbeat means a lost
-- connection, not a lost GPS signal. Status values are unchanged; "stationary"
-- and "connection lost" are derived when the Admin map is loaded.
--
-- Additive and nullable: the app version before this change keeps working.
-- Apply before deploying the app that reads these columns.
-- Safe to re-run. Requires 20261206130000.
-- Rollback:
--   ALTER TABLE public.tracking_state
--     DROP COLUMN failed_fix_attempts, DROP COLUMN last_location_error_at,
--     DROP COLUMN last_location_error, DROP COLUMN last_moved_at,
--     DROP COLUMN last_fix_accuracy_m, DROP COLUMN last_fix_at;

BEGIN;

ALTER TABLE public.tracking_state
  ADD COLUMN IF NOT EXISTS last_fix_at            timestamptz,
  ADD COLUMN IF NOT EXISTS last_fix_accuracy_m    numeric(8,1),
  ADD COLUMN IF NOT EXISTS last_moved_at          timestamptz,
  ADD COLUMN IF NOT EXISTS last_location_error    text,
  ADD COLUMN IF NOT EXISTS last_location_error_at timestamptz,
  ADD COLUMN IF NOT EXISTS failed_fix_attempts    integer NOT NULL DEFAULT 0;

ALTER TABLE public.tracking_state DROP CONSTRAINT IF EXISTS tracking_state_location_error_check;
ALTER TABLE public.tracking_state ADD CONSTRAINT tracking_state_location_error_check
  CHECK (last_location_error IS NULL OR last_location_error IN ('timeout', 'unavailable', 'low_accuracy'));

ALTER TABLE public.tracking_state DROP CONSTRAINT IF EXISTS tracking_state_failed_fix_attempts_check;
ALTER TABLE public.tracking_state ADD CONSTRAINT tracking_state_failed_fix_attempts_check
  CHECK (failed_fix_attempts BETWEEN 0 AND 10000);

-- Existing rows: their last point is the best known fix and movement time.
UPDATE public.tracking_state
   SET last_fix_at = last_recorded_at
 WHERE last_fix_at IS NULL AND last_recorded_at IS NOT NULL;
UPDATE public.tracking_state
   SET last_moved_at = anchor_started_at
 WHERE last_moved_at IS NULL AND anchor_started_at IS NOT NULL;

COMMIT;
