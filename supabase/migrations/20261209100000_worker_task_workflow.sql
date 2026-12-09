-- Worker task workflow: start → finish, task types, photo rules, handover
-- inspection, and voice descriptions.
--
-- Requested by the user on 2026-12-09. User decisions:
--   * A task has a type (standard wash, deep wash, vehicle pick-up, vehicle
--     delivery, vehicle transfer, refueling, other). Photography and
--     inspection are part of the tasks, not separate types.
--   * "Start" records the start time on the server; "Finish" records the end
--     time, and the duration is calculated (no manual duration or completion
--     time). A finished task goes to Follow-up review as before.
--   * Work performed is a written description or a voice recording.
--   * Each type has a minimum number of photos on EACH side: "before" photos
--     (taken at start) and "after" photos (taken at finish); 10 means 10 + 10.
--     Enforced at finish (`worker_task_min_photos`, mirrored in
--     src/features/work/model.ts). At most 20 per side.
--   * Other Workers taking part in a task are recorded (participant_ids).
--     Car-wash staff (not accounts) are recorded by name
--     (car_wash_participants; user decision 2026-12-09, excellence change).
--   * Pick-up and delivery (handover) also record an inspection: odometer,
--     fuel level, a condition checklist, and damage notes.
--   * A task started by mistake can be cancelled while in progress. One task
--     in progress per Worker at a time (also stops double starts).
--
-- Status: in_progress → pending (finished, waiting for review) → approved |
-- rejected; in_progress → cancelled. Reports recorded before this change
-- (no started_at, one photo in photo_path) stay valid as they are.
--
-- Access model unchanged: server-only tables (RLS forced, no policies,
-- service_role only); the app authorizes `work:submit` / `work:review`.
--
-- Apply BEFORE deploying the app version that uses these columns.
-- Safe to re-run; it also replaces the unapplied draft
-- 20261209100000_worker_work_task_type.sql if that was run.
-- Requires 20261207090000 (worker_work_reports).
-- Rollback: see the end of this file.

BEGIN;

-- ── Columns ─────────────────────────────────────────────────────────────────
ALTER TABLE public.worker_work_reports
  ADD COLUMN IF NOT EXISTS task_type          text,
  ADD COLUMN IF NOT EXISTS started_at         timestamptz,
  ADD COLUMN IF NOT EXISTS voice_path         text,
  ADD COLUMN IF NOT EXISTS voice_content_type text,
  ADD COLUMN IF NOT EXISTS voice_size_bytes   integer,
  ADD COLUMN IF NOT EXISTS odometer_km        integer,
  ADD COLUMN IF NOT EXISTS fuel_level         text,
  ADD COLUMN IF NOT EXISTS condition_check    jsonb,
  ADD COLUMN IF NOT EXISTS damage_notes       text,
  ADD COLUMN IF NOT EXISTS participant_ids    uuid[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS car_wash_participants text[] NOT NULL DEFAULT '{}';

-- Car-wash staff names: trimmed, single-spaced, 2–80 characters each.
CREATE OR REPLACE FUNCTION public.worker_car_wash_names_valid(p_names text[])
RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce(bool_and(n = btrim(n) AND n !~ '\s{2,}' AND char_length(n) BETWEEN 2 AND 80), true) FROM unnest(p_names) AS n;
$$;
REVOKE ALL ON FUNCTION public.worker_car_wash_names_valid(text[]) FROM PUBLIC, anon, authenticated;

-- The draft migration allowed two types that were removed; map them to "other".
ALTER TABLE public.worker_work_reports DISABLE TRIGGER worker_work_reports_guard_update;
ALTER TABLE public.worker_work_reports DROP CONSTRAINT IF EXISTS worker_work_reports_task_type_check;
UPDATE public.worker_work_reports SET task_type = 'other' WHERE task_type IN ('inspection', 'photography');
ALTER TABLE public.worker_work_reports ENABLE TRIGGER worker_work_reports_guard_update;

-- Fields set only when a task is finished (or only on older reports).
ALTER TABLE public.worker_work_reports
  ALTER COLUMN title DROP NOT NULL,
  ALTER COLUMN duration_minutes DROP NOT NULL,
  ALTER COLUMN completed_at DROP NOT NULL,
  ALTER COLUMN photo_path DROP NOT NULL,
  ALTER COLUMN photo_content_type DROP NOT NULL,
  ALTER COLUMN photo_size_bytes DROP NOT NULL,
  ALTER COLUMN status SET DEFAULT 'in_progress';

-- ── Constraints ─────────────────────────────────────────────────────────────
ALTER TABLE public.worker_work_reports
  DROP CONSTRAINT IF EXISTS worker_work_reports_status_check,
  DROP CONSTRAINT IF EXISTS worker_work_reports_duration_minutes_check,
  DROP CONSTRAINT IF EXISTS worker_work_reports_review_pair,
  DROP CONSTRAINT IF EXISTS worker_work_reports_completed_past,
  DROP CONSTRAINT IF EXISTS worker_work_reports_shape,
  DROP CONSTRAINT IF EXISTS worker_work_reports_times,
  DROP CONSTRAINT IF EXISTS worker_work_reports_new_task,
  DROP CONSTRAINT IF EXISTS worker_work_reports_voice,
  DROP CONSTRAINT IF EXISTS worker_work_reports_inspection_values,
  DROP CONSTRAINT IF EXISTS worker_work_reports_handover_inspection,
  DROP CONSTRAINT IF EXISTS worker_work_reports_participants,
  DROP CONSTRAINT IF EXISTS worker_work_reports_car_wash;

ALTER TABLE public.worker_work_reports
  ADD CONSTRAINT worker_work_reports_status_check
    CHECK (status IN ('in_progress', 'pending', 'approved', 'rejected', 'cancelled')),
  ADD CONSTRAINT worker_work_reports_task_type_check CHECK (
    task_type IS NULL OR task_type IN ('standard_wash', 'deep_wash', 'vehicle_pickup', 'vehicle_delivery', 'vehicle_transfer', 'refueling', 'other')
  ),
  -- Up to 7 days (a task left running over several shifts).
  ADD CONSTRAINT worker_work_reports_duration_minutes_check
    CHECK (duration_minutes IS NULL OR duration_minutes BETWEEN 1 AND 10080),
  ADD CONSTRAINT worker_work_reports_review_pair CHECK (
    (status IN ('approved', 'rejected')) = (reviewed_by IS NOT NULL)
    AND (reviewed_by IS NULL) = (reviewed_at IS NULL)
    AND (status IN ('approved', 'rejected') OR review_note IS NULL)
  ),
  -- In progress / cancelled: started, not finished. Finished: time and duration.
  ADD CONSTRAINT worker_work_reports_shape CHECK (
    CASE
      WHEN status IN ('in_progress', 'cancelled') THEN started_at IS NOT NULL AND completed_at IS NULL AND duration_minutes IS NULL
      ELSE completed_at IS NOT NULL AND duration_minutes IS NOT NULL
    END
  ),
  -- New tasks finish after they start; older reports were dated after the work.
  ADD CONSTRAINT worker_work_reports_times CHECK (
    CASE
      WHEN started_at IS NULL THEN completed_at <= created_at + interval '5 minutes'
      ELSE completed_at IS NULL OR completed_at >= started_at
    END
  ),
  -- New tasks: a type, a description or a voice recording, and a vehicle unless "other".
  ADD CONSTRAINT worker_work_reports_new_task CHECK (
    started_at IS NULL OR (
      task_type IS NOT NULL
      AND (title IS NOT NULL OR voice_path IS NOT NULL)
      AND (task_type = 'other' OR vehicle_id IS NOT NULL)
    )
  ),
  ADD CONSTRAINT worker_work_reports_voice CHECK (
    (voice_path IS NULL) = (voice_content_type IS NULL)
    AND (voice_path IS NULL) = (voice_size_bytes IS NULL)
    AND (voice_path IS NULL OR char_length(voice_path) BETWEEN 10 AND 300)
    AND (voice_content_type IS NULL OR voice_content_type IN ('audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg'))
    AND (voice_size_bytes IS NULL OR voice_size_bytes BETWEEN 1 AND 5242880)
  ),
  ADD CONSTRAINT worker_work_reports_inspection_values CHECK (
    (odometer_km IS NULL OR odometer_km BETWEEN 0 AND 2000000)
    AND (fuel_level IS NULL OR fuel_level IN ('empty', 'quarter', 'half', 'three_quarters', 'full'))
    AND (condition_check IS NULL OR jsonb_typeof(condition_check) = 'object')
    AND (damage_notes IS NULL OR char_length(damage_notes) BETWEEN 1 AND 1000)
  ),
  ADD CONSTRAINT worker_work_reports_handover_inspection CHECK (
    task_type IS NULL OR task_type NOT IN ('vehicle_pickup', 'vehicle_delivery')
    OR status IN ('in_progress', 'cancelled')
    OR (odometer_km IS NOT NULL AND fuel_level IS NOT NULL AND condition_check IS NOT NULL)
  ),
  -- Up to 10 other Workers (the app checks they are Worker accounts), never the task's own Worker.
  ADD CONSTRAINT worker_work_reports_participants CHECK (
    cardinality(participant_ids) <= 10 AND NOT (worker_id = ANY (participant_ids))
  ),
  -- Up to 10 car-wash staff names.
  ADD CONSTRAINT worker_work_reports_car_wash CHECK (
    cardinality(car_wash_participants) <= 10 AND public.worker_car_wash_names_valid(car_wash_participants)
  );

CREATE UNIQUE INDEX IF NOT EXISTS worker_work_reports_voice_path_key ON public.worker_work_reports (voice_path) WHERE voice_path IS NOT NULL;
-- One task in progress per Worker.
CREATE UNIQUE INDEX IF NOT EXISTS worker_work_reports_one_active_idx ON public.worker_work_reports (worker_id) WHERE status = 'in_progress';

-- ── Photos (many per task) ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.worker_work_photos (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id     uuid        NOT NULL REFERENCES public.worker_work_reports (id) ON DELETE RESTRICT,
  phase         text        NOT NULL DEFAULT 'after' CHECK (phase IN ('before', 'after')),
  path          text        NOT NULL UNIQUE CHECK (char_length(path) BETWEEN 10 AND 300),
  content_type  text        NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
  size_bytes    integer     NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
  created_at    timestamptz NOT NULL DEFAULT now()
);
-- For a re-run on a table created by an earlier version of this file.
ALTER TABLE public.worker_work_photos ADD COLUMN IF NOT EXISTS phase text NOT NULL DEFAULT 'after';
ALTER TABLE public.worker_work_photos DROP CONSTRAINT IF EXISTS worker_work_photos_phase_check;
ALTER TABLE public.worker_work_photos ADD CONSTRAINT worker_work_photos_phase_check CHECK (phase IN ('before', 'after'));
CREATE INDEX IF NOT EXISTS worker_work_photos_report_idx ON public.worker_work_photos (report_id, phase, created_at);

-- Minimum photos per side (before / after) for a task type to finish (mirror of MIN_PHOTOS in the app).
CREATE OR REPLACE FUNCTION public.worker_task_min_photos(p_task_type text)
RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE p_task_type
    WHEN 'deep_wash' THEN 10
    WHEN 'vehicle_pickup' THEN 10
    WHEN 'vehicle_delivery' THEN 10
    WHEN 'standard_wash' THEN 5
    WHEN 'vehicle_transfer' THEN 4
    WHEN 'refueling' THEN 1
    ELSE 0
  END;
$$;
REVOKE ALL ON FUNCTION public.worker_task_min_photos(text) FROM PUBLIC, anon, authenticated;

-- Photos are added only while the task is in progress, at most 20 per side.
-- Locks the task row so a concurrent finish sees a stable count.
CREATE OR REPLACE FUNCTION public.worker_work_photos_guard_insert()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_status text;
BEGIN
  SELECT r.status INTO v_status FROM public.worker_work_reports r WHERE r.id = NEW.report_id FOR UPDATE;
  IF v_status IS DISTINCT FROM 'in_progress' THEN
    RAISE EXCEPTION 'photos can be added only to a task in progress' USING ERRCODE = '23514';
  END IF;
  IF (SELECT count(*) FROM public.worker_work_photos p WHERE p.report_id = NEW.report_id AND p.phase = NEW.phase) >= 20 THEN
    RAISE EXCEPTION 'a task has at most 20 % photos', NEW.phase USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER worker_work_photos_guard_insert
  BEFORE INSERT ON public.worker_work_photos
  FOR EACH ROW EXECUTE FUNCTION public.worker_work_photos_guard_insert();
REVOKE ALL ON FUNCTION public.worker_work_photos_guard_insert() FROM PUBLIC, anon, authenticated;

ALTER TABLE public.worker_work_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.worker_work_photos FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.worker_work_photos FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.worker_work_photos TO service_role;
REVOKE UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES ON public.worker_work_photos FROM service_role;

-- ── Transitions ─────────────────────────────────────────────────────────────
-- in_progress → pending (finish: enough photos) | cancelled; pending →
-- approved | rejected (final, reviewer is not the worker). What the task is
-- (type, vehicle, description, voice, start) never changes; finishing sets
-- only the finish fields; a review sets only the review fields.
CREATE OR REPLACE FUNCTION public.worker_work_reports_guard_update()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_before integer;
  v_after integer;
  v_min integer;
BEGIN
  IF OLD.status NOT IN ('in_progress', 'pending') THEN
    RAISE EXCEPTION 'work report % is final', OLD.id USING ERRCODE = '23514';
  END IF;
  IF (NEW.id, NEW.worker_id, NEW.vehicle_id, NEW.title, NEW.task_type, NEW.difficulty, NEW.started_at, NEW.participant_ids, NEW.car_wash_participants,
      NEW.voice_path, NEW.voice_content_type, NEW.voice_size_bytes,
      NEW.photo_path, NEW.photo_content_type, NEW.photo_size_bytes, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.worker_id, OLD.vehicle_id, OLD.title, OLD.task_type, OLD.difficulty, OLD.started_at, OLD.participant_ids, OLD.car_wash_participants,
      OLD.voice_path, OLD.voice_content_type, OLD.voice_size_bytes,
      OLD.photo_path, OLD.photo_content_type, OLD.photo_size_bytes, OLD.created_at) THEN
    RAISE EXCEPTION 'a work report''s task details cannot change' USING ERRCODE = '23514';
  END IF;

  IF OLD.status = 'in_progress' THEN
    IF NEW.status = 'pending' THEN
      v_min := public.worker_task_min_photos(OLD.task_type);
      SELECT count(*) FILTER (WHERE p.phase = 'before'), count(*) FILTER (WHERE p.phase = 'after')
        INTO v_before, v_after
        FROM public.worker_work_photos p WHERE p.report_id = OLD.id;
      IF v_before < v_min OR v_after < v_min THEN
        RAISE EXCEPTION 'task % needs at least % before and % after photos', OLD.id, v_min, v_min USING ERRCODE = '23514';
      END IF;
    ELSIF NEW.status <> 'cancelled' THEN
      RAISE EXCEPTION 'a task in progress can only be finished or cancelled' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  -- OLD.status = 'pending': only the review decision.
  IF NEW.status NOT IN ('approved', 'rejected')
     OR (NEW.duration_minutes, NEW.completed_at, NEW.notes, NEW.odometer_km, NEW.fuel_level, NEW.condition_check, NEW.damage_notes)
        IS DISTINCT FROM
        (OLD.duration_minutes, OLD.completed_at, OLD.notes, OLD.odometer_km, OLD.fuel_level, OLD.condition_check, OLD.damage_notes) THEN
    RAISE EXCEPTION 'only a review decision may change a finished work report' USING ERRCODE = '23514';
  END IF;
  IF NEW.reviewed_by = OLD.worker_id THEN
    RAISE EXCEPTION 'a worker cannot review their own work' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.worker_work_reports_guard_update() FROM PUBLIC, anon, authenticated;

-- ── Voice recordings bucket (private; server reads/writes only) ────────────
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('worker-work-voice', 'worker-work-voice', false, 5242880, ARRAY['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;

COMMIT;

-- Rollback (only while no new-style tasks exist; empty the voice bucket first):
--   BEGIN;
--   DROP TABLE public.worker_work_photos;
--   DROP FUNCTION public.worker_work_photos_guard_insert();
--   DROP FUNCTION public.worker_task_min_photos(text);
--   DROP INDEX public.worker_work_reports_one_active_idx;
--   DROP INDEX public.worker_work_reports_voice_path_key;
--   ALTER TABLE public.worker_work_reports DROP CONSTRAINT worker_work_reports_participants, DROP COLUMN participant_ids;
--   ALTER TABLE public.worker_work_reports DROP CONSTRAINT worker_work_reports_car_wash, DROP COLUMN car_wash_participants;
--   DROP FUNCTION public.worker_car_wash_names_valid(text[]);
--   ALTER TABLE public.worker_work_reports
--     DROP CONSTRAINT worker_work_reports_task_type_check, DROP CONSTRAINT worker_work_reports_shape,
--     DROP CONSTRAINT worker_work_reports_times, DROP CONSTRAINT worker_work_reports_new_task,
--     DROP CONSTRAINT worker_work_reports_voice, DROP CONSTRAINT worker_work_reports_inspection_values,
--     DROP CONSTRAINT worker_work_reports_handover_inspection,
--     DROP COLUMN task_type, DROP COLUMN started_at, DROP COLUMN voice_path, DROP COLUMN voice_content_type,
--     DROP COLUMN voice_size_bytes, DROP COLUMN odometer_km, DROP COLUMN fuel_level, DROP COLUMN condition_check,
--     DROP COLUMN damage_notes;
--   -- then restore NOT NULLs, the status/duration/review_pair/completed_past
--   -- checks, and the guard function from 20261207090000_followup_pages.sql.
--   DELETE FROM storage.buckets WHERE id = 'worker-work-voice';
--   COMMIT;
