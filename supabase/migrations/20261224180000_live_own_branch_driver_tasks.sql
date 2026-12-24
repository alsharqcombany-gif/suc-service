-- Two changes that open pages missed (QA audit 2026-12-24).
--
-- 1. A person moved to another branch: their own open pages kept the old branch until the next page. The app now
--    sends one signal on that person's own channel (area "accounts", no names) after the move; the page renders again.
-- 2. A task assigned to a Driver: the Applications department's open driver profile lists it but was not told. One
--    signal to that department (area "tasks", with the Driver's id) when a task of a Driver changes.
-- Nothing else is written; no data, table or existing function changes. The app version before this one ignores both.
-- Safe to re-run. Rollback: end of file.

BEGIN;

CREATE OR REPLACE FUNCTION public.live_account_changed(p_user uuid)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  SELECT public.live_send('live:user:' || p_user, 'accounts', NULL, NULL) WHERE p_user IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION public.live_account_changed(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.live_account_changed(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.live_signal_driver_task()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_people uuid[];
BEGIN
  IF TG_OP = 'UPDATE' AND to_jsonb(NEW) - 'updated_at' = to_jsonb(OLD) - 'updated_at' THEN
    RETURN NULL;
  END IF;
  IF TG_OP <> 'DELETE' THEN v_people := ARRAY[NEW.assignee_id, NEW.backup_id]; END IF;
  IF TG_OP <> 'INSERT' THEN v_people := v_people || ARRAY[OLD.assignee_id, OLD.backup_id]; END IF;
  SELECT array_agg(u.id) INTO v_people FROM auth.users u WHERE u.id = ANY (v_people) AND u.raw_app_meta_data ->> 'role' = 'driver';
  IF v_people IS NOT NULL THEN
    PERFORM public.live_send('live:role:applications', 'tasks', v_people[1]::text, jsonb_build_object('refs', to_jsonb(v_people)));
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'live signal failed: %', SQLSTATE;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.live_signal_driver_task() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS live_signal_driver_task ON public.assigned_tasks;
CREATE TRIGGER live_signal_driver_task AFTER INSERT OR UPDATE OR DELETE ON public.assigned_tasks
  FOR EACH ROW EXECUTE FUNCTION public.live_signal_driver_task();

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261224180000', 'live_own_branch_driver_tasks') ON CONFLICT DO NOTHING;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Rollback:
--   BEGIN;
--   DROP TRIGGER live_signal_driver_task ON public.assigned_tasks;
--   DROP FUNCTION public.live_signal_driver_task();
--   DROP FUNCTION public.live_account_changed(uuid);
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261224180000';
--   COMMIT;
