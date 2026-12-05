-- Registration contact: email OR phone (at least one).
--
-- Requests with an email still need email verification before review.
-- Phone-only requests cannot be verified automatically (no SMS provider), so
-- they go straight to the Admin queue and are shown as "phone not verified".
-- Rollback: see the end of this file.

BEGIN;

ALTER TABLE public.registration_requests ALTER COLUMN email DROP NOT NULL;

-- At least one way to reach the applicant.
ALTER TABLE public.registration_requests
  ADD CONSTRAINT registration_requests_contact CHECK (email IS NOT NULL OR phone IS NOT NULL);

-- Phones are stored in E.164 form (+9665XXXXXXXX), normalized by the server.
ALTER TABLE public.registration_requests
  ADD CONSTRAINT registration_requests_phone_e164 CHECK (phone IS NULL OR phone ~ '^\+[1-9][0-9]{7,14}$');

-- A request is reviewable once its email is verified, or immediately when it has no email.
ALTER TABLE public.registration_requests DROP CONSTRAINT registration_requests_verified_before_claim;
ALTER TABLE public.registration_requests
  ADD CONSTRAINT registration_requests_reviewable_before_claim
  CHECK (status = 'pending' OR email_verified_at IS NOT NULL OR email IS NULL);

-- One open request per phone number (the email index already allows many NULLs).
CREATE UNIQUE INDEX registration_requests_phone_key ON public.registration_requests (phone) WHERE phone IS NOT NULL;

DROP INDEX public.registration_requests_review_idx;
CREATE INDEX registration_requests_review_idx ON public.registration_requests (created_at)
  WHERE email_verified_at IS NOT NULL OR email IS NULL;

-- Whether an Auth account already uses this phone. auth.users stores phones without '+'.
CREATE FUNCTION public.registration_phone_has_account(p_phone text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM auth.users WHERE ltrim(phone, '+') = ltrim(p_phone, '+') AND coalesce(phone, '') <> '');
$$;

REVOKE ALL ON FUNCTION public.registration_phone_has_account(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.registration_phone_has_account(text) TO service_role;

COMMIT;

-- Rollback (fails while phone-only requests exist; delete or reject them first):
--   DROP FUNCTION public.registration_phone_has_account(text);
--   DROP INDEX public.registration_requests_review_idx;
--   CREATE INDEX registration_requests_review_idx ON public.registration_requests (created_at) WHERE email_verified_at IS NOT NULL;
--   DROP INDEX public.registration_requests_phone_key;
--   ALTER TABLE public.registration_requests DROP CONSTRAINT registration_requests_reviewable_before_claim;
--   ALTER TABLE public.registration_requests ADD CONSTRAINT registration_requests_verified_before_claim CHECK (status = 'pending' OR email_verified_at IS NOT NULL);
--   ALTER TABLE public.registration_requests DROP CONSTRAINT registration_requests_phone_e164;
--   ALTER TABLE public.registration_requests DROP CONSTRAINT registration_requests_contact;
--   ALTER TABLE public.registration_requests ALTER COLUMN email SET NOT NULL;
