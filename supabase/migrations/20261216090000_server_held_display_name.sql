-- Server-held display names (production audit v4, 2026-12-16).
--
-- Finding: `auth.users.raw_user_meta_data` is writable by its owner straight through the Supabase
-- Auth API with the public key (`supabase.auth.updateUser({ data: { full_name } })`), bypassing the
-- app server. Every name colleagues, Admins and the support desk see was read from it, so any user
-- could rename themselves (for example as the Admin) everywhere. Verified with a Worker, Driver and
-- Supervisor token (qa-audit/v4/10-direct-attack.mjs).
--
-- Fix: the name others see is read from `raw_app_meta_data.full_name` (writable by the service role
-- only). Accounts are created with both (registration approval, provisioning scripts); this
-- migration mirrors every existing name. Readers fall back to user_metadata only when app_metadata
-- has no `full_name` key at all (same rule as src/features/auth/display-name.ts).
--
-- Safe to re-run: the backfill skips accounts that already hold the key, and functions are replaced
-- with identical signatures. Rollback: re-create the two functions from 20261215090000/20261206090000
-- (the extra app_metadata key is harmless and can stay).

BEGIN;

UPDATE auth.users u
SET raw_app_meta_data = coalesce(u.raw_app_meta_data, '{}'::jsonb) || jsonb_build_object('full_name', btrim(u.raw_user_meta_data ->> 'full_name'))
WHERE NOT (coalesce(u.raw_app_meta_data, '{}'::jsonb) ? 'full_name')
  AND nullif(btrim(u.raw_user_meta_data ->> 'full_name'), '') IS NOT NULL;

CREATE OR REPLACE FUNCTION public.account_display_name(p_app jsonb, p_user jsonb)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT nullif(btrim(CASE WHEN coalesce(p_app, '{}'::jsonb) ? 'full_name' THEN p_app ->> 'full_name' ELSE p_user ->> 'full_name' END), '');
$$;
REVOKE ALL ON FUNCTION public.account_display_name(jsonb, jsonb) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.branch_supervisor_options()
 RETURNS TABLE(id uuid, full_name text, username text, assignable boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 SELECT u.id,
 public.account_display_name(u.raw_app_meta_data, u.raw_user_meta_data),
 nullif(u.raw_app_meta_data ->> 'username', ''),
 coalesce(u.raw_app_meta_data ->> 'role', '') = 'supervisor'
 FROM auth.users u
 WHERE (SELECT public.request_app_role()) IN ('admin', 'developer')
 AND (u.raw_app_meta_data ->> 'role' = 'supervisor'
 OR u.id IN (SELECT b.supervisor_id FROM public.branches b WHERE b.supervisor_id IS NOT NULL))
 ORDER BY 2 NULLS LAST, 3;
$function$;

CREATE OR REPLACE FUNCTION public.admin_communication_contacts()
 RETURNS TABLE(id uuid, full_name text, username text, role text, last_message_body text, last_message_at timestamp with time zone, last_message_mine boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
#variable_conflict use_column
DECLARE
 v_caller uuid := public.admin_communication_require_caller();
BEGIN
 RETURN QUERY
 SELECT u.id,
 public.account_display_name(u.raw_app_meta_data, u.raw_user_meta_data),
 nullif(u.raw_app_meta_data ->> 'username', ''),
 u.raw_app_meta_data ->> 'role',
 left(m.body, 200),
 m.created_at,
 m.sender_id = v_caller
 FROM auth.users u
 LEFT JOIN LATERAL (
 SELECT msg.body, msg.created_at, msg.sender_id
 FROM public.messages msg
 WHERE msg.conversation_id = public.admin_communication_direct_conversation(v_caller, u.id)
 ORDER BY msg.created_at DESC, msg.id DESC
 LIMIT 1
 ) m ON true
 WHERE u.id <> v_caller
 AND u.deleted_at IS NULL
 AND public.admin_communication_role_allowed(u.raw_app_meta_data ->> 'role')
 AND coalesce(public.admin_communication_pair_allowed(v_caller, u.id), false)
 ORDER BY m.created_at DESC NULLS LAST, 2 NULLS LAST, 3
 LIMIT 1000;
END;
$function$;

COMMIT;
