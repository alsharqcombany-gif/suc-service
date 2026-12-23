-- No function in public can be called without signing in (2026-12-23).
--
-- Two functions still had the default "everyone may execute":
--   rls_auto_enable()          event trigger that turns RLS on for new tables; an event trigger needs no EXECUTE grant to fire.
--   tracking_point_allowed()   used in CHECK constraints, which run with the rights of whoever writes the row, so the roles
--                              that can write those tables (authenticated, service_role) keep it.
-- Rollback:
--   GRANT EXECUTE ON FUNCTION public.rls_auto_enable() TO PUBLIC;
--   GRANT EXECUTE ON FUNCTION public.tracking_point_allowed(numeric, numeric) TO PUBLIC;

BEGIN;

-- Supabase creates this one only in projects made with "automatic RLS", so a new project may not have it.
DO $$ BEGIN
  IF to_regprocedure('public.rls_auto_enable()') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated;
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.tracking_point_allowed(numeric, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tracking_point_allowed(numeric, numeric) TO authenticated, service_role;

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261223211000', 'function_execute_grants') ON CONFLICT DO NOTHING;

COMMIT;
