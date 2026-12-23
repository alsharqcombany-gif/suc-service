-- Drivers' phone numbers for the Applications Department's drivers pages (2026-12-23).
--
-- account_directory leaves phone numbers out on purpose, so the drivers page read every account's full Auth record
-- to show the drivers' numbers. This returns only an id and a number, and only for Driver accounts.
-- The number is the one accountPhone (src/features/auth/display-name.ts) picks: from the profile, else the contact
-- phone, else the sign-in phone; an empty value never hides the next one. Drivers without a number are left out.
-- Service role only: the app checks `drivers:view` before it asks.
-- Additive: no data, table or existing function changes. Safe to re-run. Apply before the app version that calls it
-- (without it the pages work, with the phone numbers empty).
-- Rollback: DROP FUNCTION public.driver_phones(uuid[]);

BEGIN;

CREATE OR REPLACE FUNCTION public.driver_phones(p_ids uuid[] DEFAULT NULL)
RETURNS TABLE(id uuid, phone text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT d.id, d.phone
  FROM (
    SELECT u.id, coalesce(
      CASE WHEN jsonb_typeof(u.raw_user_meta_data #> '{profile,phone}') = 'string'
           THEN nullif(btrim(u.raw_user_meta_data #>> '{profile,phone}', E' \t\r\n'), '') END,
      CASE WHEN jsonb_typeof(u.raw_app_meta_data -> 'contact_phone') = 'string'
           THEN nullif(btrim(u.raw_app_meta_data ->> 'contact_phone', E' \t\r\n'), '') END,
      nullif(btrim(u.phone::text, E' \t\r\n'), '')) AS phone
    FROM auth.users u
    WHERE u.raw_app_meta_data ->> 'role' = 'driver'
      AND (p_ids IS NULL OR u.id = ANY (p_ids))
  ) d
  WHERE d.phone IS NOT NULL
  ORDER BY d.id;
$$;
REVOKE ALL ON FUNCTION public.driver_phones(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.driver_phones(uuid[]) TO service_role;

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261223230000', 'driver_phones') ON CONFLICT DO NOTHING;

NOTIFY pgrst, 'reload schema';

COMMIT;
