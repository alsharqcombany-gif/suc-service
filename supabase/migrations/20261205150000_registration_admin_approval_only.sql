-- Registration: Admin approval is the only gate. No email or phone verification.
--
-- At submission the server now creates the Auth user (with the applicant's own
-- password, marked confirmed, `app_metadata.status = 'pending'` and no role, so
-- sign-in is refused) and a request row that references it. Approval gives the
-- account its role; rejection deletes the row and the Auth user.
--
-- Apply with the Supabase CLI (`supabase db push`) or paste into the SQL editor.
-- Open requests made under the old flow have no Auth user and cannot be
-- approved with the new code, so they are deleted here; the applicants must
-- register again.
-- Rollback: see the end of this file.

BEGIN;

DELETE FROM public.registration_requests;

ALTER TABLE public.registration_requests DROP CONSTRAINT IF EXISTS registration_requests_reviewable_before_claim;
ALTER TABLE public.registration_requests DROP CONSTRAINT IF EXISTS registration_requests_verified_before_claim;
ALTER TABLE public.registration_requests DROP CONSTRAINT IF EXISTS registration_requests_token_pair;

DROP INDEX IF EXISTS public.registration_requests_review_idx;
DROP INDEX IF EXISTS public.registration_requests_unverified_idx;

ALTER TABLE public.registration_requests
  DROP COLUMN verification_token_hash,
  DROP COLUMN verification_expires_at,
  DROP COLUMN email_verified_at;

-- The pending Auth user. Deleting the user (e.g. from the Supabase dashboard) removes its request.
ALTER TABLE public.registration_requests
  ADD COLUMN user_id uuid NOT NULL UNIQUE REFERENCES auth.users (id) ON DELETE CASCADE;

-- Admin queue, oldest first.
CREATE INDEX registration_requests_review_idx ON public.registration_requests (created_at);

-- Existence checks are now done by Auth itself when the user is created.
DROP FUNCTION IF EXISTS public.registration_email_has_account(text);
DROP FUNCTION IF EXISTS public.registration_phone_has_account(text);

COMMIT;

-- Rollback (deletes open requests; their pending Auth users must be removed by hand):
--   BEGIN;
--   DELETE FROM public.registration_requests;
--   DROP INDEX public.registration_requests_review_idx;
--   ALTER TABLE public.registration_requests DROP COLUMN user_id;
--   ALTER TABLE public.registration_requests
--     ADD COLUMN verification_token_hash char(64) UNIQUE,
--     ADD COLUMN verification_expires_at timestamptz,
--     ADD COLUMN email_verified_at timestamptz;
--   then re-run the relevant parts of the two earlier registration migrations.
--   COMMIT;
