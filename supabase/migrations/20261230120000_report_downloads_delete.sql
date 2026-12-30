-- Deleting a previous report (user request 2026-12-30).
--
-- "Previous reports" gets a delete button: a person deletes their own stored copy, for good. Until now the app could
-- only read and add rows (20261210120000). Rows still cannot be changed.
--
-- Access model otherwise unchanged: RLS forced, no policies, service_role only; the app authorizes `reports:view` and
-- deletes only rows of the caller's own user id.
-- EFFECT ON EXISTING DATA: none. Works with the app version before this one. Apply BEFORE deploying the app version that
-- shows the button (until then deleting answers "could not be deleted"). Safe to re-run.
-- Rollback: end of file.

BEGIN;

GRANT DELETE ON public.report_downloads TO service_role;

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261230120000', 'report_downloads_delete') ON CONFLICT DO NOTHING;

COMMIT;

-- Rollback:
--   BEGIN;
--   REVOKE DELETE ON public.report_downloads FROM service_role;
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261230120000';
--   COMMIT;
