-- A reason is written or recorded, never both (user request 2026-12-30): a hold's reason and a fault report's reason.
--
-- Until now both were required in writing and a recording was added to the text. Now the recording replaces the text,
-- as it already did for a task's description, its notes and a trip's reason.
--
-- Contents:
--   1. work_task_holds.reason and vehicle_fault_reports.description may be NULL, only when there is a recording
--   2. work_hold_add_voice(): p_reason may be NULL; the hold then keeps the recording alone
--
-- vehicle_fault_report_create() needs no change: it stores p_description as given, and notifications.body may be NULL.
-- The app drops the text when a recording comes with it. The database still accepts both: older records have both, and
-- so does the app version before this one.
-- EFFECT ON EXISTING DATA: none. Apply BEFORE deploying the app version that uses it.
-- Safe to re-run. Rollback: end of file.

BEGIN;

ALTER TABLE public.work_task_holds ALTER COLUMN reason DROP NOT NULL;
ALTER TABLE public.work_task_holds DROP CONSTRAINT IF EXISTS work_task_holds_reason_given;
ALTER TABLE public.work_task_holds ADD CONSTRAINT work_task_holds_reason_given CHECK (num_nonnulls(reason, voice_path) > 0);

ALTER TABLE public.vehicle_fault_reports ALTER COLUMN description DROP NOT NULL;
ALTER TABLE public.vehicle_fault_reports DROP CONSTRAINT IF EXISTS vehicle_fault_reports_reason_given;
ALTER TABLE public.vehicle_fault_reports ADD CONSTRAINT vehicle_fault_reports_reason_given CHECK (num_nonnulls(description, voice_path) > 0);

-- As in 20261224120000, with a reason that may be missing. work_hold_add() and assigned_task_hold_add() keep their
-- rules and ask for a text: they get a stand-in, taken off again in the same transaction.
CREATE OR REPLACE FUNCTION public.work_hold_add_voice(
  p_report uuid, p_task uuid, p_actor uuid, p_reason text, p_open_ended boolean,
  p_voice_path text, p_voice_content_type text, p_voice_size integer
)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_outcome text;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
BEGIN
  IF num_nonnulls(p_report, p_task) <> 1 THEN RAISE EXCEPTION 'suc:not_found' USING ERRCODE = 'P0001'; END IF;
  IF p_report IS NOT NULL THEN
    v_outcome := public.work_hold_add(p_report, p_actor, coalesce(v_reason, '--'), p_open_ended);
  ELSE
    v_outcome := public.assigned_task_hold_add(p_task, p_actor, coalesce(v_reason, '--'), p_open_ended);
  END IF;
  -- The hold just added: requested_at is this transaction's time.
  UPDATE public.work_task_holds
     SET reason = v_reason, voice_path = p_voice_path, voice_content_type = p_voice_content_type, voice_size_bytes = p_voice_size
   WHERE worker_id = p_actor AND requested_at = now() AND voice_path IS NULL
     AND report_id IS NOT DISTINCT FROM p_report AND assigned_task_id IS NOT DISTINCT FROM p_task;
  IF NOT FOUND THEN RAISE EXCEPTION 'the hold for the recording was not found'; END IF;
  RETURN v_outcome;
END;
$$;
REVOKE ALL ON FUNCTION public.work_hold_add_voice(uuid, uuid, uuid, text, boolean, text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.work_hold_add_voice(uuid, uuid, uuid, text, boolean, text, text, integer) TO service_role;

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261230230000', 'reason_written_or_recorded') ON CONFLICT DO NOTHING;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Rollback (recorded reasons get a fixed text):
--   BEGIN;
--   Run CREATE OR REPLACE FUNCTION public.work_hold_add_voice from 20261224120000_hold_voice.sql.
--   UPDATE public.work_task_holds SET reason = 'تسجيل صوتي' WHERE reason IS NULL;
--   UPDATE public.vehicle_fault_reports SET description = 'تسجيل صوتي' WHERE description IS NULL;
--   ALTER TABLE public.work_task_holds DROP CONSTRAINT work_task_holds_reason_given, ALTER COLUMN reason SET NOT NULL;
--   ALTER TABLE public.vehicle_fault_reports DROP CONSTRAINT vehicle_fault_reports_reason_given, ALTER COLUMN description SET NOT NULL;
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261230230000';
--   COMMIT;
