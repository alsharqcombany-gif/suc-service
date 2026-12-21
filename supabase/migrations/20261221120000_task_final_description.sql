-- A task has two descriptions (user request 2026-12-21): the first, written or recorded when the
-- task starts, never changes afterwards; the second (final), written or recorded while working.
-- Apply before deploying the app version that reads the final_* columns.

BEGIN;

ALTER TABLE public.worker_work_reports
  ADD COLUMN final_description        text,
  ADD COLUMN final_voice_path         text,
  ADD COLUMN final_voice_content_type text,
  ADD COLUMN final_voice_size_bytes   integer,
  ADD CONSTRAINT worker_work_reports_final_description CHECK (
    final_description IS NULL OR char_length(final_description) BETWEEN 2 AND 150
  ),
  ADD CONSTRAINT worker_work_reports_final_voice CHECK (
    (final_voice_path IS NULL) = (final_voice_content_type IS NULL)
    AND (final_voice_path IS NULL) = (final_voice_size_bytes IS NULL)
    AND (final_voice_path IS NULL OR char_length(final_voice_path) BETWEEN 10 AND 300)
    AND (final_voice_content_type IS NULL OR final_voice_content_type IN ('audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg'))
    AND (final_voice_size_bytes IS NULL OR final_voice_size_bytes BETWEEN 1 AND 5242880)
  );

-- Runs beside worker_work_reports_guard_update(), which already refuses any change to a paused or
-- final task and to the first voice recording.
CREATE FUNCTION public.worker_work_reports_guard_descriptions()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.title IS DISTINCT FROM OLD.title THEN
    RAISE EXCEPTION 'the first description of a task cannot change' USING ERRCODE = '23514';
  END IF;
  IF (NEW.final_description, NEW.final_voice_path, NEW.final_voice_content_type, NEW.final_voice_size_bytes)
     IS DISTINCT FROM
     (OLD.final_description, OLD.final_voice_path, OLD.final_voice_content_type, OLD.final_voice_size_bytes)
     AND NOT (OLD.status = 'in_progress' AND NEW.status = 'in_progress') THEN
    RAISE EXCEPTION 'the final description can change only while the task is in progress' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.worker_work_reports_guard_descriptions() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER worker_work_reports_guard_descriptions
  BEFORE UPDATE ON public.worker_work_reports
  FOR EACH ROW EXECUTE FUNCTION public.worker_work_reports_guard_descriptions();

COMMIT;

-- Rollback (loses final descriptions; remove their files from worker-work-voice first):
--   DROP TRIGGER worker_work_reports_guard_descriptions ON public.worker_work_reports;
--   DROP FUNCTION public.worker_work_reports_guard_descriptions();
--   ALTER TABLE public.worker_work_reports DROP COLUMN final_description, DROP COLUMN final_voice_path,
--     DROP COLUMN final_voice_content_type, DROP COLUMN final_voice_size_bytes;
