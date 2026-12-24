-- Annual evaluations (user request 2026-12-24): an evaluation's period may be the calendar year
-- (1 January to 31 December, Asia/Riyadh), beside month, quarter and fixed dates.
--
-- Only widens the allowed values: existing evaluations, their results and the app version before this
-- one are unaffected. The app computes the year's results from the same task buckets as the other periods.

BEGIN;

ALTER TABLE public.branch_evaluations DROP CONSTRAINT IF EXISTS branch_evaluations_period_check;
ALTER TABLE public.branch_evaluations ADD CONSTRAINT branch_evaluations_period_check CHECK (period IN ('month', 'quarter', 'year', 'custom'));

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261224150000', 'evaluation_year_period') ON CONFLICT DO NOTHING;

COMMIT;

-- Rollback (annual evaluations must be deleted or changed to another period first):
--   BEGIN;
--   ALTER TABLE public.branch_evaluations DROP CONSTRAINT branch_evaluations_period_check;
--   ALTER TABLE public.branch_evaluations ADD CONSTRAINT branch_evaluations_period_check CHECK (period IN ('month', 'quarter', 'custom'));
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261224150000';
--   COMMIT;
