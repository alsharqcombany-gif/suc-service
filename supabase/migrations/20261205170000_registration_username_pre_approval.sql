-- Registration: no Auth user before Admin approval; accounts sign in with a username.
--
-- A request now holds the applicant's chosen username, an email and/or a phone
-- (contact details only, at least one), and a bcrypt hash of the chosen
-- password (never the password itself). Approval creates the Auth user from
-- that hash with the Admin-approved role and deletes the row; rejection deletes
-- the row. Sign-in accepts a username, email, or phone: the server resolves it
-- to the account's Auth email with `account_login_email`, so Supabase Phone
-- Auth (and an SMS provider) is not needed.
--
-- Replaces 20261205150000 (pending Auth users). Apply in the SQL editor or with
-- `supabase db push`. Rollback: see the end of this file.

BEGIN;

-- Requests from the previous flow reference pending Auth users; remove both.
DELETE FROM auth.users u
USING public.registration_requests r
WHERE r.user_id = u.id
  AND u.raw_app_meta_data->>'status' = 'pending'
  AND NOT (u.raw_app_meta_data ? 'role');
DELETE FROM public.registration_requests;

ALTER TABLE public.registration_requests DROP COLUMN IF EXISTS user_id;

ALTER TABLE public.registration_requests
  ADD COLUMN username      text NOT NULL CHECK (username ~ '^[a-z0-9][a-z0-9._-]{2,31}$'),
  -- bcrypt ($2a$/$2b$, cost >= 10). Deleted with the row on approval or rejection.
  ADD COLUMN password_hash text NOT NULL CHECK (password_hash ~ '^\$2[ab]\$[1-3][0-9]\$[./A-Za-z0-9]{53}$');

CREATE UNIQUE INDEX registration_requests_username_key ON public.registration_requests (username);

-- Contact checks from 20261205120000 stay: email OR phone (at least one), phone in E.164,
-- one open request per email and per phone.

-- Whether an account already uses this username (stored in server-only app_metadata).
CREATE FUNCTION public.registration_username_taken(p_username text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM auth.users WHERE lower(raw_app_meta_data->>'username') = lower(p_username));
$$;

-- Whether an account already uses this email.
CREATE OR REPLACE FUNCTION public.registration_email_has_account(p_email text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM auth.users WHERE lower(email) = lower(p_email));
$$;

-- Whether an account already uses this contact phone (E.164, server-only app_metadata).
CREATE OR REPLACE FUNCTION public.registration_phone_has_account(p_phone text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM auth.users WHERE raw_app_meta_data->>'contact_phone' = p_phone);
$$;

-- Sign-in lookup: the Auth email of the account whose username, email, or
-- contact phone matches (in that order). `p_phone` is the identifier
-- normalized to E.164 by the server, or NULL.
CREATE FUNCTION public.account_login_email(p_identifier text, p_phone text)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT email FROM (
    SELECT email, 1 AS rank FROM auth.users WHERE lower(raw_app_meta_data->>'username') = lower(p_identifier)
    UNION ALL
    SELECT email, 2 FROM auth.users WHERE lower(email) = lower(p_identifier)
    UNION ALL
    SELECT email, 3 FROM auth.users WHERE p_phone IS NOT NULL AND raw_app_meta_data->>'contact_phone' = p_phone
  ) matches
  WHERE email IS NOT NULL
  ORDER BY rank
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.registration_username_taken(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.registration_email_has_account(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.registration_phone_has_account(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.account_login_email(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.registration_username_taken(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.registration_email_has_account(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.registration_phone_has_account(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.account_login_email(text, text) TO service_role;

COMMIT;

-- Rollback (deletes open requests):
--   BEGIN;
--   DELETE FROM public.registration_requests;
--   DROP FUNCTION public.account_login_email(text, text);
--   DROP FUNCTION public.registration_username_taken(text);
--   DROP INDEX public.registration_requests_username_key;
--   ALTER TABLE public.registration_requests DROP COLUMN password_hash, DROP COLUMN username;
--   ALTER TABLE public.registration_requests ADD COLUMN user_id uuid NOT NULL UNIQUE REFERENCES auth.users (id) ON DELETE CASCADE;
--   COMMIT;
