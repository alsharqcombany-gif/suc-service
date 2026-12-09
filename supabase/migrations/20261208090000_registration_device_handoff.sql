-- Registration: remember the applicant's device until the Admin decides, and
-- sign the applicant in once, automatically, after approval.
--
-- At submission the server sets a random, httpOnly device cookie and stores
-- only its SHA-256 hash with the request (`device_token_hash`). It grants no
-- session and no access: it only lets the pending page find its own request.
--
-- The request row is still deleted by both decisions (existing data policy).
-- The decision is kept separately in `registration_handoffs`, keyed by the
-- token hash, with no personal data:
--   approved → the new account's id, usable exactly once (consumed_at) before
--              expires_at, to mint a normal Supabase session on that device;
--   rejected → shown once to the applicant, then deleted.
-- Expired, consumed, and acknowledged rows are purged daily.
--
-- Access model (same as registration_requests): RLS forced, no policies, no
-- anon/authenticated privileges; only the server's service_role key is used.
-- Rollback: see the end of this file.

BEGIN;

ALTER TABLE public.registration_requests
  ADD COLUMN device_token_hash char(64) UNIQUE
    CHECK (device_token_hash IS NULL OR device_token_hash ~ '^[0-9a-f]{64}$');

CREATE TABLE public.registration_handoffs (
  token_hash   char(64)    PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  outcome      text        NOT NULL CHECK (outcome IN ('approved', 'rejected')),
  user_id      uuid        REFERENCES auth.users (id) ON DELETE CASCADE,
  decided_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  consumed_at  timestamptz,
  CONSTRAINT registration_handoffs_user_matches_outcome
    CHECK ((outcome = 'approved') = (user_id IS NOT NULL)),
  CONSTRAINT registration_handoffs_only_approved_consumed
    CHECK (consumed_at IS NULL OR outcome = 'approved')
);

CREATE INDEX registration_handoffs_expires_idx ON public.registration_handoffs (expires_at);

ALTER TABLE public.registration_handoffs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.registration_handoffs FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.registration_handoffs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.registration_handoffs TO service_role;

-- Daily retention: expired or consumed handoffs serve no purpose.
CREATE FUNCTION public.purge_registration_handoffs()
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  removed bigint;
BEGIN
  DELETE FROM public.registration_handoffs
  WHERE expires_at < now() OR consumed_at IS NOT NULL;
  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN removed;
END;
$$;
REVOKE ALL ON FUNCTION public.purge_registration_handoffs() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_registration_handoffs() TO service_role;

CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'suc-registration-handoff-retention';
SELECT cron.schedule('suc-registration-handoff-retention', '15 3 * * *', 'SELECT public.purge_registration_handoffs();');

COMMIT;

-- Rollback (devices waiting on a request fall back to normal sign-in):
--   BEGIN;
--   SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'suc-registration-handoff-retention';
--   DROP FUNCTION public.purge_registration_handoffs();
--   DROP TABLE public.registration_handoffs;
--   ALTER TABLE public.registration_requests DROP COLUMN device_token_hash;
--   COMMIT;
