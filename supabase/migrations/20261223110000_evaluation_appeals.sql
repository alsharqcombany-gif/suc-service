-- Worker appeals against an evaluation (user decisions 2026-12-22).
--
-- Decided by the user:
--   * A Worker may appeal a task's evaluation when it was rejected, or approved below an Admin-set threshold of
--     Follow-up points or stars (shown to the Worker). Both thresholds start unset: until an Admin sets one, only
--     rejected tasks can be appealed (no threshold is assumed).
--   * One appeal per Worker per week (Sunday–Saturday, Riyadh time); withdrawn and refused appeals count. Within
--     7 days of the evaluation. One open appeal per task; the same evaluation is appealed once, a new appeal is
--     possible after a re-review. All enforced here.
--   * Shared tasks: any credited Worker may appeal (the creator, and the participants of a Car Wash task); the
--     decision applies to the task and so to every credited Worker. Car Wash accounts cannot appeal.
--   * Only an Admin decides (never Developer): keep the evaluation, modify it (decision, points, stars), or reopen
--     the task for Follow-up to review again. The task type's original rating is kept (restored when the task is
--     approved again). Full history, permanent.
--   * Rankings are computed from the tasks when shown (evaluation_task_buckets), so a change shows in every past
--     period at once; evaluation_ranking_changes records, per credited Worker and month, the results before and
--     after and the reason.
--
-- Access: tables are server-only (RLS forced, no grants). The functions take the acting account (the server
-- authorizes first, as for work_hold_*) and are granted to service_role only; each checks that account's role
-- in auth.users again. Live: changes signal the Admins, Follow-up and the credited Workers ('appeals').
-- Requires 20261220220000. Safe to re-run. Rollback: end of file.

BEGIN;

-- ── 1. Settings, report columns, tables ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.appeal_settings (
  id           boolean     PRIMARY KEY DEFAULT true CHECK (id),
  -- Appealable when Follow-up's points are below this (0–10 scale) / stars below this (1–10). NULL: not used.
  points_below smallint    CHECK (points_below BETWEEN 1 AND 10),
  stars_below  smallint    CHECK (stars_below BETWEEN 2 AND 10),
  updated_by   uuid        REFERENCES auth.users (id) ON DELETE SET NULL,
  updated_at   timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.appeal_settings (id) VALUES (true) ON CONFLICT (id) DO NOTHING;
ALTER TABLE public.appeal_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.appeal_settings FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.appeal_settings FROM PUBLIC, anon, authenticated;

ALTER TABLE public.worker_work_reports
  -- Times the task went back to Follow-up after an appeal (shown to Follow-up as "reopened").
  ADD COLUMN IF NOT EXISTS reopened_count  smallint    NOT NULL DEFAULT 0 CHECK (reopened_count >= 0),
  ADD COLUMN IF NOT EXISTS reopened_at     timestamptz,
  -- The task type's rating and stars from the first approval, kept while the task is not approved.
  ADD COLUMN IF NOT EXISTS rating_kept     boolean     NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS kept_rating     smallint,
  ADD COLUMN IF NOT EXISTS kept_type_stars numeric(5,2);

CREATE TABLE IF NOT EXISTS public.work_report_appeals (
  id                   uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id            uuid        NOT NULL REFERENCES public.worker_work_reports (id) ON DELETE RESTRICT,
  worker_id            uuid        NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  -- Every Worker credited with the task when the appeal was made (all hear the decision).
  credited_ids         uuid[]      NOT NULL CHECK (cardinality(credited_ids) BETWEEN 1 AND 11),
  -- Sunday (Riyadh) of the week it was made: one per Worker per week.
  week_start           date        NOT NULL,
  reason               text        NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 10 AND 1000),
  status               text        NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'withdrawn', 'kept', 'modified', 'reopened')),
  -- The evaluation appealed against, as it was.
  appealed_status      text        NOT NULL CHECK (appealed_status IN ('approved', 'rejected')),
  appealed_points      smallint,
  appealed_stars       smallint,
  appealed_reviewed_at timestamptz NOT NULL,
  decision_note        text        CHECK (decision_note IS NULL OR char_length(btrim(decision_note)) BETWEEN 2 AND 1000),
  decided_by           uuid        REFERENCES auth.users (id) ON DELETE SET NULL,
  decided_at           timestamptz,
  -- Reopened: when Follow-up reviewed the task again.
  rereviewed_at        timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT work_report_appeals_week UNIQUE (worker_id, week_start),
  CONSTRAINT work_report_appeals_decided CHECK ((status IN ('open', 'withdrawn')) = (decided_at IS NULL) AND (decided_at IS NULL OR decision_note IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS work_report_appeals_one_open ON public.work_report_appeals (report_id) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS work_report_appeals_report_idx ON public.work_report_appeals (report_id, created_at DESC);
CREATE INDEX IF NOT EXISTS work_report_appeals_open_idx ON public.work_report_appeals (created_at DESC) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS work_report_appeals_credited_idx ON public.work_report_appeals USING gin (credited_ids);
ALTER TABLE public.work_report_appeals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_report_appeals FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.work_report_appeals FROM PUBLIC, anon, authenticated;

-- Every change of a task's evaluation through an appeal (and its re-review), permanent.
CREATE TABLE IF NOT EXISTS public.work_report_evaluation_history (
  id         bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  report_id  uuid        NOT NULL REFERENCES public.worker_work_reports (id) ON DELETE RESTRICT,
  appeal_id  uuid        REFERENCES public.work_report_appeals (id) ON DELETE RESTRICT,
  action     text        NOT NULL CHECK (action IN ('appealed', 'withdrawn', 'kept', 'modified', 'reopened', 'rereviewed')),
  actor_id   uuid        REFERENCES auth.users (id) ON DELETE SET NULL,
  reason     text,
  before     jsonb       NOT NULL,
  after      jsonb       NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS work_report_evaluation_history_report_idx ON public.work_report_evaluation_history (report_id, created_at);
ALTER TABLE public.work_report_evaluation_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_report_evaluation_history FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.work_report_evaluation_history FROM PUBLIC, anon, authenticated;

-- Per credited Worker and Riyadh month of the task: what entered their results before and after, and why.
CREATE TABLE IF NOT EXISTS public.evaluation_ranking_changes (
  id         bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  history_id bigint      NOT NULL REFERENCES public.work_report_evaluation_history (id) ON DELETE RESTRICT,
  report_id  uuid        NOT NULL REFERENCES public.worker_work_reports (id) ON DELETE RESTRICT,
  worker_id  uuid        NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  month      date        NOT NULL,
  before     jsonb       NOT NULL,
  after      jsonb       NOT NULL,
  reason     text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS evaluation_ranking_changes_worker_idx ON public.evaluation_ranking_changes (worker_id, month);
ALTER TABLE public.evaluation_ranking_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.evaluation_ranking_changes FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.evaluation_ranking_changes FROM PUBLIC, anon, authenticated;

-- ── 2. Triggers on the tasks: the appeal exception, the kept rating, the re-review ──
-- As in 20261220220000, plus the appeal exception at the top.
CREATE OR REPLACE FUNCTION public.worker_work_reports_guard_update()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_before integer;
  v_after integer;
  v_min_before integer;
  v_min_after integer;
  v_evaluated boolean;
BEGIN
  -- An Admin's appeal decision (appeal_decide, this migration) changes the evaluation of a final task itself,
  -- inside its own transaction; nothing else may pass here.
  IF current_setting('suc.appeal_report', true) = OLD.id::text THEN
    RETURN NEW;
  END IF;
  IF OLD.status NOT IN ('in_progress', 'pending') THEN
    RAISE EXCEPTION 'work report % is final', OLD.id USING ERRCODE = '23514';
  END IF;
  IF (NEW.id, NEW.worker_id, NEW.vehicle_id, NEW.interrupts, NEW.task_type, NEW.started_at, NEW.participant_ids, NEW.car_wash_participants,
      NEW.voice_path, NEW.voice_content_type, NEW.voice_size_bytes,
      NEW.photo_path, NEW.photo_content_type, NEW.photo_size_bytes, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.worker_id, OLD.vehicle_id, OLD.interrupts, OLD.task_type, OLD.started_at, OLD.participant_ids, OLD.car_wash_participants,
      OLD.voice_path, OLD.voice_content_type, OLD.voice_size_bytes,
      OLD.photo_path, OLD.photo_content_type, OLD.photo_size_bytes, OLD.created_at) THEN
    RAISE EXCEPTION 'a work report''s task details cannot change' USING ERRCODE = '23514';
  END IF;

  IF NEW.title IS DISTINCT FROM OLD.title AND NOT (OLD.status = 'in_progress' AND NEW.status = 'in_progress') THEN
    RAISE EXCEPTION 'a work report''s task details cannot change' USING ERRCODE = '23514';
  END IF;

  IF OLD.status = 'in_progress' THEN
    IF public.work_report_paused(OLD.id) THEN
      RAISE EXCEPTION 'suc:on_hold' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.status IN ('pending', 'recorded') THEN
      v_min_before := coalesce(OLD.min_photos_before, public.worker_task_min_photos(OLD.task_type));
      v_min_after := coalesce(OLD.min_photos_after, public.worker_task_min_photos(OLD.task_type));
      SELECT count(*) FILTER (WHERE p.phase = 'before'), count(*) FILTER (WHERE p.phase = 'after')
        INTO v_before, v_after
        FROM public.worker_work_photos p WHERE p.report_id = OLD.id;
      IF v_before < v_min_before OR v_after < v_min_after THEN
        RAISE EXCEPTION 'task % needs at least % before and % after photos', OLD.id, v_min_before, v_min_after USING ERRCODE = '23514';
      END IF;

      SELECT t.evaluated INTO v_evaluated
        FROM public.worker_task_types t WHERE t.key = OLD.task_type;
      -- A missing catalog row retains the previous reviewed workflow; only a
      -- known type explicitly configured as unevaluated may be recorded.
      v_evaluated := coalesce(v_evaluated, true);
      IF NEW.status = 'recorded' AND v_evaluated THEN
        RAISE EXCEPTION 'only unevaluated task types can be recorded directly' USING ERRCODE = '23514';
      END IF;
      IF NEW.status = 'recorded'
         AND (NEW.review_note IS NOT NULL OR NEW.reviewed_by IS NOT NULL OR NEW.reviewed_at IS NOT NULL) THEN
        RAISE EXCEPTION 'an unevaluated task cannot have review metadata' USING ERRCODE = '23514';
      END IF;
      IF NEW.status = 'pending' AND NOT v_evaluated THEN
        NEW.status := 'recorded';
      END IF;
    ELSIF NEW.status = 'in_progress' THEN
      IF (NEW.duration_minutes, NEW.completed_at, NEW.odometer_km, NEW.fuel_level, NEW.condition_check, NEW.damage_notes, NEW.min_photos_before, NEW.min_photos_after, NEW.allotted_minutes)
         IS DISTINCT FROM
         (OLD.duration_minutes, OLD.completed_at, OLD.odometer_km, OLD.fuel_level, OLD.condition_check, OLD.damage_notes, OLD.min_photos_before, OLD.min_photos_after, OLD.allotted_minutes) THEN
        RAISE EXCEPTION 'only the description and notes of a task in progress can change' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW.status <> 'cancelled' THEN
      RAISE EXCEPTION 'a task in progress can only be finished or cancelled' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  -- An unevaluated task that was already waiting in Follow-up is moved out of
  -- the queue without changing its work data or assigning a reviewer/rating.
  IF NEW.status = 'recorded' THEN
    SELECT t.evaluated INTO v_evaluated
      FROM public.worker_task_types t WHERE t.key = OLD.task_type;
    IF coalesce(v_evaluated, true) THEN
      RAISE EXCEPTION 'only unevaluated task types can be recorded directly' USING ERRCODE = '23514';
    END IF;
    IF (NEW.duration_minutes, NEW.completed_at, NEW.notes, NEW.odometer_km, NEW.fuel_level, NEW.condition_check, NEW.damage_notes,
        NEW.review_note, NEW.reviewed_by, NEW.reviewed_at, NEW.rating, NEW.type_stars, NEW.followup_rating, NEW.followup_stars)
       IS DISTINCT FROM
       (OLD.duration_minutes, OLD.completed_at, OLD.notes, OLD.odometer_km, OLD.fuel_level, OLD.condition_check, OLD.damage_notes,
        OLD.review_note, OLD.reviewed_by, OLD.reviewed_at, OLD.rating, OLD.type_stars, OLD.followup_rating, OLD.followup_stars) THEN
      RAISE EXCEPTION 'recording an unevaluated task cannot change its work data' USING ERRCODE = '23514';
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

-- As in 20261220130000, plus: an appeal decision sets the evaluation itself; a task approved again after an
-- appeal gets its first rating back (kept_*), not the task type's current one.
CREATE OR REPLACE FUNCTION public.worker_work_reports_rating_snapshot()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF current_setting('suc.appeal_report', true) = OLD.id::text THEN
    RETURN NEW;
  END IF;
  IF OLD.status = 'pending' AND NEW.status = 'approved' THEN
    NEW.rating_kept := false;
    IF OLD.rating_kept THEN
      NEW.rating := OLD.kept_rating;
      NEW.type_stars := OLD.kept_type_stars;
    ELSE
      SELECT t.rating, t.evaluation_stars INTO NEW.rating, NEW.type_stars
        FROM public.worker_task_types t WHERE t.key = OLD.task_type;
      IF NOT FOUND THEN
        NEW.rating := NULL;
        NEW.type_stars := NULL;
      END IF;
    END IF;
  ELSE
    NEW.rating := OLD.rating;
    NEW.type_stars := OLD.type_stars;
    NEW.followup_rating := OLD.followup_rating;
    NEW.followup_stars := OLD.followup_stars;
  END IF;
  -- Appeal bookkeeping changes only through the appeal functions.
  NEW.reopened_count := OLD.reopened_count;
  NEW.reopened_at := OLD.reopened_at;
  IF NOT (OLD.status = 'pending' AND NEW.status = 'approved') THEN
    NEW.rating_kept := OLD.rating_kept;
  END IF;
  -- (kept_* stay as they are: read once the task is approved again)
  NEW.kept_rating := OLD.kept_rating;
  NEW.kept_type_stars := OLD.kept_type_stars;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.worker_work_reports_rating_snapshot() FROM PUBLIC, anon, authenticated;

-- What of a task enters the results (and its history).
CREATE OR REPLACE FUNCTION public.appeal_evaluation_json(p_report public.worker_work_reports)
RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'status', p_report.status, 'rating', p_report.rating, 'type_stars', p_report.type_stars,
    'followup_rating', p_report.followup_rating, 'followup_stars', p_report.followup_stars,
    'reviewed_by', p_report.reviewed_by, 'reviewed_at', p_report.reviewed_at, 'review_note', p_report.review_note);
$$;
REVOKE ALL ON FUNCTION public.appeal_evaluation_json(public.worker_work_reports) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.appeal_credited(p_report public.worker_work_reports)
RETURNS uuid[]
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT ARRAY[p_report.worker_id] || CASE WHEN p_report.credit_participants THEN coalesce(p_report.participant_ids, '{}') ELSE '{}'::uuid[] END;
$$;
REVOKE ALL ON FUNCTION public.appeal_credited(public.worker_work_reports) FROM PUBLIC, anon, authenticated;

-- One history line, plus a ranking line per credited Worker when what enters the results changed.
CREATE OR REPLACE FUNCTION public.appeal_record(p_report public.worker_work_reports, p_appeal uuid, p_action text, p_actor uuid, p_reason text, p_before jsonb, p_after jsonb)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_history bigint;
  v_counted jsonb := '["status","rating","type_stars","followup_rating","followup_stars"]';
  v_changed boolean;
BEGIN
  INSERT INTO public.work_report_evaluation_history (report_id, appeal_id, action, actor_id, reason, before, after)
  VALUES (p_report.id, p_appeal, p_action, p_actor, p_reason, p_before, p_after)
  RETURNING id INTO v_history;
  SELECT bool_or(p_before -> k IS DISTINCT FROM p_after -> k) INTO v_changed FROM jsonb_array_elements_text(v_counted) AS k;
  IF coalesce(v_changed, false) AND p_report.completed_at IS NOT NULL THEN
    INSERT INTO public.evaluation_ranking_changes (history_id, report_id, worker_id, month, before, after, reason)
    SELECT v_history, p_report.id, w, date_trunc('month', p_report.completed_at AT TIME ZONE 'Asia/Riyadh')::date, p_before, p_after, p_reason
    FROM unnest(public.appeal_credited(p_report)) AS w
    WHERE EXISTS (SELECT 1 FROM auth.users u WHERE u.id = w);
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.appeal_record(public.worker_work_reports, uuid, text, uuid, text, jsonb, jsonb) FROM PUBLIC, anon, authenticated;

-- Follow-up's review of a reopened task: recorded, and the appeal marked re-reviewed.
CREATE OR REPLACE FUNCTION public.worker_work_reports_rereviewed()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_appeal uuid;
BEGIN
  UPDATE public.work_report_appeals a SET rereviewed_at = now()
  WHERE a.report_id = NEW.id AND a.status = 'reopened' AND a.rereviewed_at IS NULL
  RETURNING a.id INTO v_appeal;
  PERFORM public.appeal_record(NEW, v_appeal, 'rereviewed', NEW.reviewed_by, NEW.review_note,
    public.appeal_evaluation_json(OLD), public.appeal_evaluation_json(NEW));
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.worker_work_reports_rereviewed() FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE TRIGGER worker_work_reports_rereviewed
  AFTER UPDATE OF status ON public.worker_work_reports
  FOR EACH ROW WHEN (OLD.status = 'pending' AND NEW.status IN ('approved', 'rejected') AND NEW.reopened_count > 0)
  EXECUTE FUNCTION public.worker_work_reports_rereviewed();

-- ── 3. Rules ────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.appeal_week_start(p_at timestamptz)
RETURNS date
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT (p_at AT TIME ZONE 'Asia/Riyadh')::date - extract(dow FROM (p_at AT TIME ZONE 'Asia/Riyadh'))::integer;
$$;
REVOKE ALL ON FUNCTION public.appeal_week_start(timestamptz) FROM PUBLIC, anon, authenticated;

-- What the Worker is told: the thresholds and the time allowed.
CREATE OR REPLACE FUNCTION public.appeal_rules()
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('points_below', s.points_below, 'stars_below', s.stars_below, 'days', 7)
  FROM public.appeal_settings s WHERE s.id;
$$;
REVOKE ALL ON FUNCTION public.appeal_rules() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.appeal_rules() TO service_role;

-- Why p_worker may not appeal p_report now ('ok' when they may). One rule set for the page and for appeal_submit.
CREATE OR REPLACE FUNCTION public.appeal_refusal(p_report uuid, p_worker uuid, p_now timestamptz DEFAULT now())
RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_report public.worker_work_reports;
  v_settings public.appeal_settings;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = p_worker AND u.raw_app_meta_data ->> 'role' = 'worker') THEN
    RETURN 'role';
  END IF;
  SELECT * INTO v_report FROM public.worker_work_reports r WHERE r.id = p_report;
  IF v_report.id IS NULL OR NOT (p_worker = ANY (public.appeal_credited(v_report))) THEN
    RETURN 'notFound';
  END IF;
  IF v_report.status NOT IN ('approved', 'rejected') OR v_report.reviewed_at IS NULL THEN
    RETURN 'notEvaluated';
  END IF;
  SELECT * INTO v_settings FROM public.appeal_settings s WHERE s.id;
  IF v_report.status = 'approved' AND NOT (
       (v_settings.points_below IS NOT NULL AND v_report.followup_rating IS NOT NULL AND v_report.followup_rating < v_settings.points_below)
    OR (v_settings.stars_below IS NOT NULL AND v_report.followup_stars IS NOT NULL AND v_report.followup_stars < v_settings.stars_below)) THEN
    RETURN 'notPoor';
  END IF;
  IF p_now > v_report.reviewed_at + interval '7 days' THEN
    RETURN 'expired';
  END IF;
  IF EXISTS (SELECT 1 FROM public.work_report_appeals a WHERE a.report_id = p_report AND (a.status = 'open' OR a.appealed_reviewed_at = v_report.reviewed_at)) THEN
    RETURN 'alreadyAppealed';
  END IF;
  IF EXISTS (SELECT 1 FROM public.work_report_appeals a WHERE a.worker_id = p_worker AND a.week_start = public.appeal_week_start(p_now)) THEN
    RETURN 'weekly';
  END IF;
  RETURN 'ok';
END;
$$;
REVOKE ALL ON FUNCTION public.appeal_refusal(uuid, uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.appeal_refusal(uuid, uuid, timestamptz) TO service_role;

-- ── 4. Worker: appeal, withdraw ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.appeal_submit(p_report uuid, p_worker uuid, p_reason text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_report public.worker_work_reports;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_refusal text;
  v_id uuid;
BEGIN
  -- One at a time per Worker and per task (the weekly and open-appeal rules are also unique indexes).
  PERFORM pg_advisory_xact_lock(hashtext('suc-appeal'), hashtext(p_worker::text));
  SELECT * INTO v_report FROM public.worker_work_reports r WHERE r.id = p_report FOR UPDATE;
  v_refusal := public.appeal_refusal(p_report, p_worker);
  IF v_refusal <> 'ok' THEN
    RAISE EXCEPTION 'suc:appeal_%', v_refusal USING ERRCODE = 'P0001';
  END IF;
  IF char_length(v_reason) NOT BETWEEN 10 AND 1000 THEN
    RAISE EXCEPTION 'suc:appeal_reason' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO public.work_report_appeals (report_id, worker_id, credited_ids, week_start, reason, appealed_status, appealed_points, appealed_stars, appealed_reviewed_at)
  VALUES (p_report, p_worker, public.appeal_credited(v_report), public.appeal_week_start(now()), v_reason,
          v_report.status, v_report.followup_rating, v_report.followup_stars, v_report.reviewed_at)
  RETURNING id INTO v_id;
  PERFORM public.appeal_record(v_report, v_id, 'appealed', p_worker, v_reason, public.appeal_evaluation_json(v_report), public.appeal_evaluation_json(v_report));
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.appeal_submit(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.appeal_submit(uuid, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.appeal_withdraw(p_appeal uuid, p_worker uuid)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_appeal public.work_report_appeals;
  v_report public.worker_work_reports;
BEGIN
  UPDATE public.work_report_appeals a SET status = 'withdrawn'
  WHERE a.id = p_appeal AND a.worker_id = p_worker AND a.status = 'open'
  RETURNING * INTO v_appeal;
  IF v_appeal.id IS NULL THEN
    RAISE EXCEPTION 'suc:appeal_notOpen' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO v_report FROM public.worker_work_reports r WHERE r.id = v_appeal.report_id;
  PERFORM public.appeal_record(v_report, v_appeal.id, 'withdrawn', p_worker, NULL, public.appeal_evaluation_json(v_report), public.appeal_evaluation_json(v_report));
END;
$$;
REVOKE ALL ON FUNCTION public.appeal_withdraw(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.appeal_withdraw(uuid, uuid) TO service_role;

-- ── 5. Admin: decide, thresholds ────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.appeal_require_admin(p_admin uuid)
RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = p_admin AND u.raw_app_meta_data ->> 'role' = 'admin' AND u.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'suc:appeal_forbidden' USING ERRCODE = '42501';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.appeal_require_admin(uuid) FROM PUBLIC, anon, authenticated;

-- p_action: 'keep' (the evaluation stands), 'modify' (p_status, and with approval p_points / p_stars), or
-- 'reopen' (back to Follow-up). p_note: the reason, required, kept with the history and shown to the Workers.
CREATE OR REPLACE FUNCTION public.appeal_decide(p_appeal uuid, p_admin uuid, p_action text, p_note text,
  p_status text DEFAULT NULL, p_points smallint DEFAULT NULL, p_stars smallint DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_appeal public.work_report_appeals;
  v_report public.worker_work_reports;
  v_after public.worker_work_reports;
  v_note text := btrim(coalesce(p_note, ''));
  v_before jsonb;
  v_rating smallint;
  v_stars numeric(5,2);
BEGIN
  PERFORM public.appeal_require_admin(p_admin);
  IF p_action NOT IN ('keep', 'modify', 'reopen') OR char_length(v_note) NOT BETWEEN 2 AND 1000 THEN
    RAISE EXCEPTION 'suc:appeal_invalid' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO v_appeal FROM public.work_report_appeals a WHERE a.id = p_appeal FOR UPDATE;
  IF v_appeal.id IS NULL OR v_appeal.status <> 'open' THEN
    RAISE EXCEPTION 'suc:appeal_notOpen' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO v_report FROM public.worker_work_reports r WHERE r.id = v_appeal.report_id FOR UPDATE;
  -- The evaluation must still be the one appealed against.
  IF v_report.status NOT IN ('approved', 'rejected') OR v_report.reviewed_at IS DISTINCT FROM v_appeal.appealed_reviewed_at THEN
    RAISE EXCEPTION 'suc:appeal_changed' USING ERRCODE = 'P0001';
  END IF;
  v_before := public.appeal_evaluation_json(v_report);

  IF p_action = 'modify' THEN
    IF p_status NOT IN ('approved', 'rejected')
       OR (p_status = 'rejected' AND (p_points IS NOT NULL OR p_stars IS NOT NULL))
       OR (p_points IS NOT NULL AND p_points NOT BETWEEN 0 AND 10)
       OR (p_stars IS NOT NULL AND p_stars NOT BETWEEN 1 AND 10) THEN
      RAISE EXCEPTION 'suc:appeal_invalid' USING ERRCODE = 'P0001';
    END IF;
    IF p_status = 'approved' THEN
      -- Approved: the first rating of the task (kept), else the task type's now (as at a first approval).
      IF v_report.status = 'approved' THEN
        v_rating := v_report.rating; v_stars := v_report.type_stars;
      ELSIF v_report.rating_kept THEN
        v_rating := v_report.kept_rating; v_stars := v_report.kept_type_stars;
      ELSE
        SELECT t.rating, t.evaluation_stars INTO v_rating, v_stars FROM public.worker_task_types t WHERE t.key = v_report.task_type;
      END IF;
    END IF;
    PERFORM set_config('suc.appeal_report', v_report.id::text, true);
    UPDATE public.worker_work_reports r SET
      status = p_status,
      rating = CASE WHEN p_status = 'approved' THEN v_rating END,
      type_stars = CASE WHEN p_status = 'approved' THEN v_stars END,
      followup_rating = CASE WHEN p_status = 'approved' THEN p_points END,
      followup_stars = CASE WHEN p_status = 'approved' THEN p_stars END,
      rating_kept = CASE WHEN p_status = 'approved' THEN false WHEN v_report.status = 'approved' THEN true ELSE r.rating_kept END,
      kept_rating = CASE WHEN p_status = 'rejected' AND v_report.status = 'approved' THEN v_report.rating ELSE r.kept_rating END,
      kept_type_stars = CASE WHEN p_status = 'rejected' AND v_report.status = 'approved' THEN v_report.type_stars ELSE r.kept_type_stars END
    WHERE r.id = v_report.id
    RETURNING * INTO v_after;
    PERFORM set_config('suc.appeal_report', '', true);
    UPDATE public.work_report_appeals a SET status = 'modified', decision_note = v_note, decided_by = p_admin, decided_at = now() WHERE a.id = p_appeal;
    PERFORM public.appeal_record(v_after, p_appeal, 'modified', p_admin, v_note, v_before, public.appeal_evaluation_json(v_after));
  ELSIF p_action = 'reopen' THEN
    PERFORM set_config('suc.appeal_report', v_report.id::text, true);
    UPDATE public.worker_work_reports r SET
      status = 'pending', reviewed_by = NULL, reviewed_at = NULL, review_note = NULL,
      rating = NULL, type_stars = NULL, followup_rating = NULL, followup_stars = NULL,
      rating_kept = CASE WHEN v_report.status = 'approved' THEN true ELSE r.rating_kept END,
      kept_rating = CASE WHEN v_report.status = 'approved' THEN v_report.rating ELSE r.kept_rating END,
      kept_type_stars = CASE WHEN v_report.status = 'approved' THEN v_report.type_stars ELSE r.kept_type_stars END,
      reopened_count = r.reopened_count + 1, reopened_at = now()
    WHERE r.id = v_report.id
    RETURNING * INTO v_after;
    PERFORM set_config('suc.appeal_report', '', true);
    UPDATE public.work_report_appeals a SET status = 'reopened', decision_note = v_note, decided_by = p_admin, decided_at = now() WHERE a.id = p_appeal;
    PERFORM public.appeal_record(v_after, p_appeal, 'reopened', p_admin, v_note, v_before, public.appeal_evaluation_json(v_after));
  ELSE
    UPDATE public.work_report_appeals a SET status = 'kept', decision_note = v_note, decided_by = p_admin, decided_at = now() WHERE a.id = p_appeal;
    PERFORM public.appeal_record(v_report, p_appeal, 'kept', p_admin, v_note, v_before, v_before);
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.appeal_decide(uuid, uuid, text, text, text, smallint, smallint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.appeal_decide(uuid, uuid, text, text, text, smallint, smallint) TO service_role;

CREATE OR REPLACE FUNCTION public.appeal_settings_set(p_admin uuid, p_points_below smallint, p_stars_below smallint)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM public.appeal_require_admin(p_admin);
  UPDATE public.appeal_settings s SET points_below = p_points_below, stars_below = p_stars_below, updated_by = p_admin, updated_at = now() WHERE s.id;
END;
$$;
REVOKE ALL ON FUNCTION public.appeal_settings_set(uuid, smallint, smallint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.appeal_settings_set(uuid, smallint, smallint) TO service_role;

-- ── 6. Live: the Admins, Follow-up (a task back in its queue) and the credited Workers ──
DO $$
BEGIN
  IF to_regprocedure('public.live_signal_row()') IS NOT NULL THEN
    CREATE OR REPLACE TRIGGER live_signal_insert AFTER INSERT ON public.work_report_appeals
      FOR EACH ROW EXECUTE FUNCTION public.live_signal_row('appeals', 'admin,followup', '', 'credited_ids');
    CREATE OR REPLACE TRIGGER live_signal_update AFTER UPDATE ON public.work_report_appeals
      FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION public.live_signal_row('appeals', 'admin,followup', '', 'credited_ids');
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Rollback (appeal history is dropped; task evaluations keep their current values):
--   BEGIN;
--   DROP TRIGGER worker_work_reports_rereviewed ON public.worker_work_reports;
--   DROP FUNCTION public.appeal_decide(uuid, uuid, text, text, text, smallint, smallint), public.appeal_settings_set(uuid, smallint, smallint),
--     public.appeal_withdraw(uuid, uuid), public.appeal_submit(uuid, uuid, text), public.appeal_refusal(uuid, uuid, timestamptz),
--     public.appeal_rules(), public.appeal_week_start(timestamptz), public.appeal_require_admin(uuid), public.worker_work_reports_rereviewed(),
--     public.appeal_record(public.worker_work_reports, uuid, text, uuid, text, jsonb, jsonb), public.appeal_credited(public.worker_work_reports),
--     public.appeal_evaluation_json(public.worker_work_reports);
--   -- re-create worker_work_reports_guard_update from 20261220220000 and worker_work_reports_rating_snapshot from 20261220130000
--   DROP TABLE public.evaluation_ranking_changes, public.work_report_evaluation_history, public.work_report_appeals, public.appeal_settings;
--   ALTER TABLE public.worker_work_reports DROP COLUMN reopened_count, DROP COLUMN reopened_at, DROP COLUMN rating_kept,
--     DROP COLUMN kept_rating, DROP COLUMN kept_type_stars;
--   COMMIT;
