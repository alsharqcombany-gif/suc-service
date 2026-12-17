-- Fault categories: a minimum duration in hours or in days.
--
-- Requested by the user on 2026-12-17: the Admin can set a category's
-- minimum completion time in hours (for example 4 hours) instead of days.
--
--   * min_hours NULL  → the minimum is min_days days (unchanged behaviour).
--   * min_hours set   → the minimum is that many hours (1–8760, i.e. up to
--     365 days); min_days then holds the hours rounded up to whole days, so
--     maintenance_fault_types_days (min ≤ default ≤ max, in days) and any
--     reader of min_days keep working.
--   * Maximum and default stay in days. When the Maintenance Supervisor may
--     choose and the minimum is in hours, the app also accepts a duration in
--     hours (minimum hours to maximum days × 24); the card is then due that
--     many hours after it opens. Days keep the 23:59 Riyadh rule.
--
-- Requires 20261213180000. Apply BEFORE deploying the app version that reads
-- min_hours. Safe to re-run. Rollback: end of file.

BEGIN;

ALTER TABLE public.maintenance_fault_types ADD COLUMN IF NOT EXISTS min_hours smallint;
ALTER TABLE public.maintenance_fault_types DROP CONSTRAINT IF EXISTS maintenance_fault_types_min_hours;
ALTER TABLE public.maintenance_fault_types
  ADD CONSTRAINT maintenance_fault_types_min_hours CHECK (
    min_hours IS NULL
    OR (min_hours BETWEEN 1 AND 8760 AND min_days = (min_hours + 23) / 24)
  );

COMMIT;

-- Rollback:
--   ALTER TABLE public.maintenance_fault_types DROP CONSTRAINT IF EXISTS maintenance_fault_types_min_hours,
--     DROP COLUMN IF EXISTS min_hours;
