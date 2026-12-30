-- Agreement to the terms with a registration request (user request 2026-12-30).
--
-- The form asks for agreement to the company's terms; the version agreed to is kept with the request (its time is
-- `created_at`) and copied to the account when the request is approved, because the request itself is deleted then.
--
-- Access model unchanged: RLS forced, no policies, service_role only. The backup role reads the new column as it reads
-- the others of this table (never the password hash or the device token hash).
-- EFFECT ON EXISTING DATA: none; requests sent before this have no version. Works with the app version before this one.
-- Apply BEFORE deploying the app version that asks for agreement (until then no request could be stored). Safe to re-run.
-- Rollback: end of file.

BEGIN;

ALTER TABLE public.registration_requests ADD COLUMN IF NOT EXISTS terms_version text;
ALTER TABLE public.registration_requests DROP CONSTRAINT IF EXISTS registration_requests_terms_version_check;
ALTER TABLE public.registration_requests ADD CONSTRAINT registration_requests_terms_version_check CHECK (terms_version IS NULL OR char_length(terms_version) BETWEEN 1 AND 20);
COMMENT ON COLUMN public.registration_requests.terms_version IS 'Version of the terms the applicant agreed to when sending the request; null: sent before they were asked.';

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'backup_reader') THEN
    GRANT SELECT (terms_version) ON public.registration_requests TO backup_reader;
  END IF;
END $$;

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261230150000', 'registration_terms') ON CONFLICT DO NOTHING;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Rollback (after the app version before this one is back):
--   BEGIN;
--   ALTER TABLE public.registration_requests DROP COLUMN IF EXISTS terms_version;
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261230150000';
--   COMMIT;
