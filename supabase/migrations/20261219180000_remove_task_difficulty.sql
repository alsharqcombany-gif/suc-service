-- Remove task difficulty levels entirely.
--
-- Requested by the user on 2026-12-19: the difficulty level (easy / medium /
-- hard) is removed from every stage (starting a task, review, evaluation
-- scoring) and from the database. A task's evaluation stars are now its
-- type's stars only.
--
-- Contents:
--   1. worker_work_reports_guard_update(): as in 20261209170000 without
--      difficulty in the frozen task details.
--   2. Rating triggers: as in 20261219120000 without difficulty_stars.
--   3. evaluation_task_buckets(): as in 20261219140000; stars = type_stars.
--   4. set_evaluation_stars(p_types, p_admin): task types only; the
--      (jsonb, jsonb, uuid) form is dropped.
--   5. Drops evaluation_difficulty_stars and the columns
--      worker_work_reports.difficulty and .difficulty_stars.
--
-- Not reversible: the stored difficulty of past tasks and the difficulty
-- stars they received are lost. Past task scores lose their difficulty part.

BEGIN;

-- ── 1. Frozen task details ──────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.worker_work_reports_guard_update()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_before integer;
  v_after integer;
  v_min_before integer;
  v_min_after integer;
BEGIN
  IF OLD.status NOT IN ('in_progress', 'pending') THEN
    RAISE EXCEPTION 'work report % is final', OLD.id USING ERRCODE = '23514';
  END IF;
  IF (NEW.id, NEW.worker_id, NEW.vehicle_id, NEW.title, NEW.task_type, NEW.started_at, NEW.participant_ids, NEW.car_wash_participants,
      NEW.voice_path, NEW.voice_content_type, NEW.voice_size_bytes,
      NEW.photo_path, NEW.photo_content_type, NEW.photo_size_bytes, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.worker_id, OLD.vehicle_id, OLD.title, OLD.task_type, OLD.started_at, OLD.participant_ids, OLD.car_wash_participants,
      OLD.voice_path, OLD.voice_content_type, OLD.voice_size_bytes,
      OLD.photo_path, OLD.photo_content_type, OLD.photo_size_bytes, OLD.created_at) THEN
    RAISE EXCEPTION 'a work report''s task details cannot change' USING ERRCODE = '23514';
  END IF;

  IF OLD.status = 'in_progress' THEN
    IF NEW.status = 'pending' THEN
      v_min_before := coalesce(OLD.min_photos_before, public.worker_task_min_photos(OLD.task_type));
      v_min_after := coalesce(OLD.min_photos_after, public.worker_task_min_photos(OLD.task_type));
      SELECT count(*) FILTER (WHERE p.phase = 'before'), count(*) FILTER (WHERE p.phase = 'after')
        INTO v_before, v_after
        FROM public.worker_work_photos p WHERE p.report_id = OLD.id;
      IF v_before < v_min_before OR v_after < v_min_after THEN
        RAISE EXCEPTION 'task % needs at least % before and % after photos', OLD.id, v_min_before, v_min_after USING ERRCODE = '23514';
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

-- ── 2. Stars received on approval ───────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.worker_work_reports_rating_snapshot()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF OLD.status = 'pending' AND NEW.status = 'approved' THEN
    SELECT t.rating, t.evaluation_stars INTO NEW.rating, NEW.type_stars
      FROM public.worker_task_types t WHERE t.key = OLD.task_type;
    IF NOT FOUND THEN
      NEW.rating := NULL;
      NEW.type_stars := NULL;
    END IF;
  ELSE
    NEW.rating := OLD.rating;
    NEW.type_stars := OLD.type_stars;
    NEW.followup_rating := OLD.followup_rating;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.worker_work_reports_rating_snapshot() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.worker_work_reports_rating_insert()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.rating := NULL;
  NEW.type_stars := NULL;
  NEW.followup_rating := NULL;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.worker_work_reports_rating_insert() FROM PUBLIC, anon, authenticated;

-- ── 3. Evaluation buckets ───────────────────────────────────────────────────
DROP FUNCTION IF EXISTS public.evaluation_task_buckets(timestamptz, timestamptz);
CREATE FUNCTION public.evaluation_task_buckets(p_from timestamptz, p_to timestamptz)
RETURNS TABLE (worker_id uuid, day date, task_type text, status text, rating smallint, followup_rating smallint, on_time boolean, tasks integer, stars numeric, starred integer)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT w.credited AS worker_id, (r.completed_at AT TIME ZONE 'Asia/Riyadh')::date AS day, r.task_type, r.status, r.rating, r.followup_rating,
         CASE WHEN r.allotted_minutes IS NULL OR r.duration_minutes IS NULL THEN NULL ELSE r.duration_minutes <= r.allotted_minutes END AS on_time,
         count(*)::integer AS tasks,
         coalesce(sum(r.type_stars), 0) AS stars,
         (count(r.type_stars))::integer AS starred
  FROM public.worker_work_reports r
  CROSS JOIN LATERAL unnest(ARRAY[r.worker_id] || CASE WHEN r.credit_participants THEN r.participant_ids ELSE '{}'::uuid[] END) AS w(credited)
  WHERE r.status IN ('pending', 'approved', 'rejected')
    AND r.completed_at >= p_from AND r.completed_at < p_to
  GROUP BY 1, 2, 3, 4, 5, 6, 7
  ORDER BY 1, 2, 3, 4, 5, 6, 7;
$$;
REVOKE ALL ON FUNCTION public.evaluation_task_buckets(timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.evaluation_task_buckets(timestamptz, timestamptz) TO service_role;

-- ── 4. Save star values (task types only) ───────────────────────────────────
-- p_types: {"<task type key>": number | null}. Unknown keys are refused; null
-- clears a value. All or nothing.
DROP FUNCTION IF EXISTS public.set_evaluation_stars(jsonb, jsonb, uuid);
CREATE OR REPLACE FUNCTION public.set_evaluation_stars(p_types jsonb, p_admin uuid)
RETURNS void
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_key text;
  v_value jsonb;
  v_count integer;
BEGIN
  IF jsonb_typeof(p_types) <> 'object' THEN
    RAISE EXCEPTION 'invalid star values' USING ERRCODE = 'check_violation';
  END IF;
  FOR v_key, v_value IN SELECT * FROM jsonb_each(p_types) LOOP
    IF jsonb_typeof(v_value) NOT IN ('number', 'null') THEN
      RAISE EXCEPTION 'invalid star value' USING ERRCODE = 'check_violation';
    END IF;
    UPDATE public.worker_task_types
      SET evaluation_stars = CASE WHEN jsonb_typeof(v_value) = 'null' THEN NULL ELSE (v_value #>> '{}')::numeric END,
          updated_by = p_admin
      WHERE key = v_key
        AND evaluation_stars IS DISTINCT FROM CASE WHEN jsonb_typeof(v_value) = 'null' THEN NULL ELSE (v_value #>> '{}')::numeric END;
    IF NOT FOUND THEN
      SELECT count(*) INTO v_count FROM public.worker_task_types WHERE key = v_key;
      IF v_count = 0 THEN
        RAISE EXCEPTION 'unknown task type' USING ERRCODE = 'foreign_key_violation';
      END IF;
    END IF;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.set_evaluation_stars(jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_evaluation_stars(jsonb, uuid) TO service_role;

-- ── 5. Drop the difficulty data ─────────────────────────────────────────────
ALTER TABLE public.worker_work_reports DROP CONSTRAINT IF EXISTS worker_work_reports_stars;
ALTER TABLE public.worker_work_reports
  DROP COLUMN IF EXISTS difficulty_stars,
  DROP COLUMN IF EXISTS difficulty;
ALTER TABLE public.worker_work_reports
  ADD CONSTRAINT worker_work_reports_stars CHECK (type_stars IS NULL OR (type_stars BETWEEN 0 AND 100 AND status = 'approved'));
DROP TABLE IF EXISTS public.evaluation_difficulty_stars;

COMMIT;

NOTIFY pgrst, 'reload schema';
