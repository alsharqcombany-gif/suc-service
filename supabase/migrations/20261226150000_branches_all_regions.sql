-- A branch no longer has a region of its own: it belongs to all regions of the Kingdom (user decision 2026-12-26).
--
-- The branch form has no region field any more and every branch shows "all regions of the Kingdom". The app no longer
-- sends or reads `branches.region`; a new branch gets the default 'all'.
--
-- EFFECT ON EXISTING DATA: none. Existing branches keep the region stored for them. It is not changed here on purpose:
-- the app version before this one hides a branch whose region it does not know. That version keeps working, for the same
-- reason only while no branch was added by the new one. Safe to re-run. Rollback: end of file.

BEGIN;

ALTER TABLE public.branches DROP CONSTRAINT IF EXISTS branches_region_check;
ALTER TABLE public.branches ADD CONSTRAINT branches_region_check CHECK (region IN ('all', 'north', 'riyadh', 'jawf', 'east', 'makkah'));
ALTER TABLE public.branches ALTER COLUMN region SET DEFAULT 'all';

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261226150000', 'branches_all_regions') ON CONFLICT DO NOTHING;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Rollback (first give each branch stored as 'all' one of the five regions, or the constraint fails):
--   BEGIN;
--   ALTER TABLE public.branches ALTER COLUMN region DROP DEFAULT;
--   ALTER TABLE public.branches DROP CONSTRAINT branches_region_check;
--   ALTER TABLE public.branches ADD CONSTRAINT branches_region_check CHECK (region IN ('north', 'riyadh', 'jawf', 'east', 'makkah'));
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261226150000';
--   NOTIFY pgrst, 'reload schema';
--   COMMIT;
