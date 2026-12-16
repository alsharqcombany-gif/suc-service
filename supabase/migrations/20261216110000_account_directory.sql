-- Slim account directory for server code (audit v5, 2026-12-16).
--
-- Finding: 14 server paths called `auth.admin.listUsers({ perPage: 1000 })` to resolve a few names,
-- roles or branches. Each call downloads every account with full Auth data: 316,625 bytes and
-- 0.4-1.4 s for 283 accounts (measured), several on pages that refresh every 15-30 s. That is the
-- main source of the 501 MB Auth egress of 2026-12-15, and it silently ignored accounts past 1,000.
--
-- This function returns only what the app reads (id, email for the Developer check, role,
-- username, branch, display names, profile branch label, ban), filtered by ids, branch and roles,
-- ordered by id so callers can page past PostgREST's 1,000-row limit. Service role only.
-- Rollback: DROP FUNCTION public.account_directory(uuid[], text, text[]); (callers would need the
-- previous listUsers code).

BEGIN;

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
           'full_name', u.raw_app_meta_data -> 'full_name')),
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
