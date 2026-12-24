-- A voice recording with the reason of a hold (user request 2026-12-24).
--
-- The hold form ("higher-priority task", "more time", and holds on assigned tasks) gets the same box as a fault
-- report: the written reason stays required, a recording may be added to it. Whoever decides the request can play it.
--
-- Contents:
--   1. work_task_holds.voice_path, voice_content_type, voice_size_bytes (all or none)
--   2. work_hold_add_voice(): adds the hold with the existing work_hold_add() / assigned_task_hold_add(), whose rules
--      are unchanged, and stores the recording on it in the same transaction
--
-- The file is in the private bucket worker-work-voice. Access model unchanged: service_role reads the table and changes
-- it only through functions; the app authorizes (`work:submit`, `tasks:assigned`).
-- EFFECT ON EXISTING DATA: none; the new columns are NULL. Apply BEFORE deploying the app version that reads them.
-- Safe to re-run. Rollback: end of file.

BEGIN;

ALTER TABLE public.work_task_holds
  ADD COLUMN IF NOT EXISTS voice_path         text,
  ADD COLUMN IF NOT EXISTS voice_content_type text,
  ADD COLUMN IF NOT EXISTS voice_size_bytes   integer;
ALTER TABLE public.work_task_holds DROP CONSTRAINT IF EXISTS work_task_holds_voice;
ALTER TABLE public.work_task_holds ADD CONSTRAINT work_task_holds_voice CHECK (
  num_nonnulls(voice_path, voice_content_type, voice_size_bytes) IN (0, 3)
  AND (voice_size_bytes IS NULL OR voice_size_bytes BETWEEN 1 AND 5242880));
CREATE UNIQUE INDEX IF NOT EXISTS work_task_holds_voice_path_key ON public.work_task_holds (voice_path) WHERE voice_path IS NOT NULL;

-- Exactly one of p_report (the Worker's own task) and p_task (an assigned task). Returns 'granted' or 'requested'.
CREATE OR REPLACE FUNCTION public.work_hold_add_voice(
  p_report uuid, p_task uuid, p_actor uuid, p_reason text, p_open_ended boolean,
  p_voice_path text, p_voice_content_type text, p_voice_size integer
)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_outcome text;
BEGIN
  IF num_nonnulls(p_report, p_task) <> 1 THEN RAISE EXCEPTION 'suc:not_found' USING ERRCODE = 'P0001'; END IF;
  IF p_report IS NOT NULL THEN
    v_outcome := public.work_hold_add(p_report, p_actor, p_reason, p_open_ended);
  ELSE
    v_outcome := public.assigned_task_hold_add(p_task, p_actor, p_reason, p_open_ended);
  END IF;
  -- The hold just added: requested_at is this transaction's time.
  UPDATE public.work_task_holds
     SET voice_path = p_voice_path, voice_content_type = p_voice_content_type, voice_size_bytes = p_voice_size
   WHERE worker_id = p_actor AND requested_at = now() AND voice_path IS NULL
     AND report_id IS NOT DISTINCT FROM p_report AND assigned_task_id IS NOT DISTINCT FROM p_task;
  IF NOT FOUND THEN RAISE EXCEPTION 'the hold for the recording was not found'; END IF;
  RETURN v_outcome;
END;
$$;
REVOKE ALL ON FUNCTION public.work_hold_add_voice(uuid, uuid, uuid, text, boolean, text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.work_hold_add_voice(uuid, uuid, uuid, text, boolean, text, text, integer) TO service_role;

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261224120000', 'hold_voice') ON CONFLICT DO NOTHING;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Rollback (recordings are no longer linked to their holds):
--   DROP FUNCTION public.work_hold_add_voice(uuid, uuid, uuid, text, boolean, text, text, integer);
--   ALTER TABLE public.work_task_holds DROP CONSTRAINT work_task_holds_voice, DROP COLUMN voice_path, DROP COLUMN voice_content_type, DROP COLUMN voice_size_bytes;
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261224120000';
