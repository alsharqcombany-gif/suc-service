-- Profile pictures.
--
-- Requested by the user on 2026-12-21: every account can upload a profile
-- picture, shown to anyone who sees that person.
--
-- Contents:
--   1. Private bucket `profile-pictures` (JPEG, up to 512 KB; the app sends
--      320 px images). No storage policies: only the server (service role)
--      writes, after checking the session and the bytes, and it serves the
--      files itself to signed-in accounts. Not part of the 90-day image
--      retention: these are account settings, not work photos.
--   2. account_directory() also returns `app_metadata.avatar`, the random id of
--      the account's current file (`{account id}/{avatar}.jpg`). Written only by
--      the server, like `full_name`. Otherwise identical to 20261216110000.
--
-- Additive. The app version that uses it works without it (initials, uploads
-- refused), and the version before ignores it. Safe to re-run.
-- Requires 20261216110000. Rollback: re-create account_directory from
-- 20261216110000; empty the bucket, then
--   DELETE FROM storage.buckets WHERE id = 'profile-pictures';
-- (the extra app_metadata key is harmless and can stay).

BEGIN;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('profile-pictures', 'profile-pictures', false, 524288, ARRAY['image/jpeg'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;

CREATE OR REPLACE FUNCTION public.account_directory(p_ids uuid[] DEFAULT NULL, p_branch text DEFAULT NULL, p_roles text[] DEFAULT NULL)
RETURNS TABLE(id uuid, email text, app_metadata jsonb, user_metadata jsonb, banned_until timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT u.id,
         u.email::text,
         jsonb_strip_nulls(jsonb_build_object(
           'role', u.raw_app_meta_data -> 'role',
           'username', u.raw_app_meta_data -> 'username',
           'branch_id', u.raw_app_meta_data -> 'branch_id',
           'full_name', u.raw_app_meta_data -> 'full_name',
           'avatar', u.raw_app_meta_data -> 'avatar')),
         jsonb_strip_nulls(jsonb_build_object(
           'full_name', u.raw_user_meta_data -> 'full_name',
           'profile', CASE WHEN jsonb_typeof(u.raw_user_meta_data -> 'profile') = 'object'
                           THEN jsonb_strip_nulls(jsonb_build_object('branch', u.raw_user_meta_data -> 'profile' -> 'branch')) END)),
         u.banned_until
  FROM auth.users u
  WHERE (p_ids IS NULL OR u.id = ANY (p_ids))
    AND (p_branch IS NULL OR u.raw_app_meta_data ->> 'branch_id' = p_branch)
    AND (p_roles IS NULL OR u.raw_app_meta_data ->> 'role' = ANY (p_roles))
  ORDER BY u.id;
$$;

REVOKE ALL ON FUNCTION public.account_directory(uuid[], text, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_directory(uuid[], text, text[]) TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
