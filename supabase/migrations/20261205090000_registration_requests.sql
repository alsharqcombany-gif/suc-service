-- Approval-based registration: pending applicants live here, never in auth.users.
--
-- Apply with the Supabase CLI (`supabase db push`) or paste into the SQL editor.
-- Applied to the suc-services project on 2026-12-05 through the SQL editor.
-- Rollback: see the end of this file.
--
-- Access model: RLS is enabled with NO policies and all privileges are revoked
-- from anon and authenticated, so only the server (service role, used after an
-- `accounts:review` check in the app) can read or change requests.

BEGIN;

CREATE TABLE public.registration_requests (
  id                       uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Every request starts as 'pending'. 'approving' is a short-lived claim held by
  -- one Admin while the account is created, so concurrent approvals cannot both
  -- proceed. Approved requests are deleted once the account exists; rejected
  -- requests are deleted immediately. No other statuses are stored.
  status                   text        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approving')),
  full_name                text        NOT NULL CHECK (char_length(full_name) BETWEEN 2 AND 100),
  email                    text        NOT NULL CHECK (email = lower(email) AND char_length(email) BETWEEN 3 AND 254),
  phone                    text        CHECK (phone IS NULL OR phone ~ '^\+?[0-9]{7,15}$'),
  -- Informational only. The Admin chooses the role at approval; Admin and
  -- Developer can never be requested.
  requested_role           text        NOT NULL CHECK (requested_role IN ('followup', 'supervisor', 'worker', 'driver')),
  locale                   text        NOT NULL DEFAULT 'ar' CHECK (locale IN ('ar', 'en', 'hi', 'ur')),
  created_at               timestamptz NOT NULL DEFAULT now(),
  -- Email verification. Only the SHA-256 hash of the token is stored.
  verification_token_hash  char(64)    UNIQUE,
  verification_expires_at  timestamptz,
  email_verified_at        timestamptz,
  -- Approval claim.
  claimed_by               uuid,
  claimed_at               timestamptz,

  CONSTRAINT registration_requests_token_pair CHECK ((verification_token_hash IS NULL) = (verification_expires_at IS NULL)),
  CONSTRAINT registration_requests_verified_before_claim CHECK (status = 'pending' OR email_verified_at IS NOT NULL),
  CONSTRAINT registration_requests_claim_pair CHECK ((status = 'approving') = (claimed_by IS NOT NULL AND claimed_at IS NOT NULL))
);

-- One open request per email address (duplicate protection, race-safe).
CREATE UNIQUE INDEX registration_requests_email_key ON public.registration_requests (email);
-- Admin queue: verified requests, oldest first.
CREATE INDEX registration_requests_review_idx ON public.registration_requests (created_at)
  WHERE email_verified_at IS NOT NULL;
-- Purging unverified requests whose link has expired.
CREATE INDEX registration_requests_unverified_idx ON public.registration_requests (verification_expires_at)
  WHERE email_verified_at IS NULL;

ALTER TABLE public.registration_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.registration_requests FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.registration_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.registration_requests TO service_role;

-- Fixed-window rate limiting shared by every app instance. Keys are SHA-256
-- hashes (never raw IPs or emails) and rows are purged once their window ends.
CREATE TABLE public.registration_rate_limits (
  bucket        char(64)    PRIMARY KEY,
  window_start  timestamptz NOT NULL,
  hits          integer     NOT NULL CHECK (hits >= 0)
);

ALTER TABLE public.registration_rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.registration_rate_limits FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.registration_rate_limits FROM PUBLIC, anon, authenticated;

-- Returns true when the call is within the limit. Atomic under concurrency
-- (single INSERT … ON CONFLICT statement).
CREATE FUNCTION public.registration_rate_limit_hit(p_bucket text, p_limit integer, p_window_seconds integer)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_hits integer;
BEGIN
  IF p_bucket !~ '^[0-9a-f]{64}$' OR p_limit < 1 OR p_window_seconds < 1 THEN
    RAISE EXCEPTION 'invalid rate limit arguments' USING ERRCODE = '22023';
  END IF;

  DELETE FROM public.registration_rate_limits
  WHERE window_start < now() - make_interval(secs => greatest(p_window_seconds, 86400));

  INSERT INTO public.registration_rate_limits AS r (bucket, window_start, hits)
  VALUES (p_bucket, now(), 1)
  ON CONFLICT (bucket) DO UPDATE
    SET hits = CASE WHEN r.window_start < now() - make_interval(secs => p_window_seconds) THEN 1 ELSE r.hits + 1 END,
        window_start = CASE WHEN r.window_start < now() - make_interval(secs => p_window_seconds) THEN now() ELSE r.window_start END
  RETURNING hits INTO v_hits;

  RETURN v_hits <= p_limit;
END;
$$;

-- Whether an Auth account already uses this email. Lets the server refuse a
-- request for an existing account without revealing it to the visitor.
CREATE FUNCTION public.registration_email_has_account(p_email text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM auth.users WHERE lower(email) = lower(p_email));
$$;

REVOKE ALL ON FUNCTION public.registration_rate_limit_hit(text, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.registration_email_has_account(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.registration_rate_limit_hit(text, integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.registration_email_has_account(text) TO service_role;

COMMIT;

-- Rollback (destroys all open requests):
--   DROP FUNCTION public.registration_email_has_account(text);
--   DROP FUNCTION public.registration_rate_limit_hit(text, integer, integer);
--   DROP TABLE public.registration_rate_limits;
--   DROP TABLE public.registration_requests;
