-- Car Wash role (المغسلة), same-day task rule, and removal of the Workers' car wash directory.
--
-- Requested by the user on 2026-12-19:
--   * A new account role `carwash`, assigned only by the Admin when approving a
--     registration request (never requested), belonging to a Sakaka branch (a
--     branch whose name contains سكاكا / Sakaka). Its dashboard is the field
--     dashboard without trips or the excellence board. It records wash tasks
--     exactly like a Worker's (worker_work_reports, Follow-up review) with any
--     Worker of the Sakaka branches taking part; those Workers get the credit
--     (evaluation stars and ratings).
--   * Nobody may create a task of the same type on the same vehicle twice in
--     one Asia/Riyadh day (cancelled tasks aside).
--   * The Workers' car wash directory (`car_washes`, 20261215100000) is removed
--     entirely.
--
-- Contents:
--   0. audit_events.actor_role accepts 'Car Wash'.
--   1. branch_options(): Car Wash accounts may read the branch list (the app
--      offers them the Sakaka branches only).
--   2. Communications: Car Wash accounts can talk like other field staff (same
--      branch for field staff to field staff).
--   3. worker_work_reports.credit_participants: true when the creator is a Car
--      Wash account, set by the database at insert and frozen after.
--   4. evaluation_task_buckets(): a Car Wash task counts for its creator and
--      for every participant (Workers).
--   5. Same-day rule: unique index on (vehicle, type, Riyadh day) for tasks
--      created from 2026-12-19 (Riyadh) on; 94 older duplicate groups in
--      suc-services are left untouched.
--   6. DROP TABLE car_washes (3 rows in suc-services when written) and its
--      trigger function. Not reversible: the rows are lost.
--
-- Requires 20261219120000. Apply BEFORE deploying the app version that uses
-- it. Safe to re-run. Rollback: end of file.

BEGIN;

-- ── 0. Audit events accept the new role's name (ROLE_BY_KEY.carwash) ────────
ALTER TABLE public.audit_events DROP CONSTRAINT IF EXISTS audit_events_actor_role_check;
ALTER TABLE public.audit_events ADD CONSTRAINT audit_events_actor_role_check
  CHECK (actor_role IN ('Admin', 'Follow-up Department', 'Maintenance Supervisor', 'Worker', 'Driver', 'Car Wash', 'Developer'));

-- ── 1. Branch choices for profile completion ────────────────────────────────
CREATE OR REPLACE FUNCTION public.branch_options()
RETURNS TABLE (id uuid, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT b.id, b.name
  FROM public.branches b
  WHERE b.status <> 'inactive'
    AND (SELECT public.request_app_role()) IN ('admin', 'followup', 'supervisor', 'worker', 'driver', 'carwash', 'developer')
  ORDER BY b.name;
$$;
REVOKE ALL ON FUNCTION public.branch_options() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.branch_options() TO authenticated;

-- ── 2. Communications ───────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_communication_role_allowed(p_role text)
RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce(p_role IN ('admin', 'followup', 'supervisor', 'worker', 'driver', 'carwash', 'developer'), false);
$$;
REVOKE ALL ON FUNCTION public.admin_communication_role_allowed(text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.admin_communication_pair_allowed(p_caller uuid, p_contact uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE
    WHEN coalesce(a.raw_app_meta_data ->> 'role', '') IN ('supervisor', 'worker', 'driver', 'carwash')
     AND coalesce(b.raw_app_meta_data ->> 'role', '') IN ('supervisor', 'worker', 'driver', 'carwash')
      THEN public.account_branch_id(a.id) IS NOT NULL AND public.account_branch_id(a.id) = public.account_branch_id(b.id)
    ELSE true
  END
  FROM auth.users a, auth.users b
  WHERE a.id = p_caller AND b.id = p_contact;
$$;
REVOKE ALL ON FUNCTION public.admin_communication_pair_allowed(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- ── 3. Credit for participants of Car Wash tasks ────────────────────────────
ALTER TABLE public.worker_work_reports ADD COLUMN IF NOT EXISTS credit_participants boolean NOT NULL DEFAULT false;

-- Reads the creator's role (auth.users is not readable by service_role): definer, fixed search_path.
CREATE OR REPLACE FUNCTION public.worker_work_reports_credit_participants()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.credit_participants := coalesce((SELECT u.raw_app_meta_data ->> 'role' FROM auth.users u WHERE u.id = NEW.worker_id) = 'carwash', false);
  ELSE
    NEW.credit_participants := OLD.credit_participants;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.worker_work_reports_credit_participants() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS worker_work_reports_credit_participants ON public.worker_work_reports;
CREATE TRIGGER worker_work_reports_credit_participants BEFORE INSERT OR UPDATE ON public.worker_work_reports
  FOR EACH ROW EXECUTE FUNCTION public.worker_work_reports_credit_participants();

-- Car Wash tasks a Worker took part in (excellence board, per month).
CREATE INDEX IF NOT EXISTS worker_work_reports_credited_idx
  ON public.worker_work_reports USING gin (participant_ids) WHERE credit_participants;

-- ── 4. Evaluation buckets ───────────────────────────────────────────────────
-- As in 20261219120000, but each task counts for its creator and, for a Car
-- Wash task, for each participant too.
DROP FUNCTION IF EXISTS public.evaluation_task_buckets(timestamptz, timestamptz);
CREATE FUNCTION public.evaluation_task_buckets(p_from timestamptz, p_to timestamptz)
RETURNS TABLE (worker_id uuid, day date, task_type text, status text, rating smallint, followup_rating smallint, on_time boolean, tasks integer, stars numeric, starred integer)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT w.credited AS worker_id, (r.completed_at AT TIME ZONE 'Asia/Riyadh')::date AS day, r.task_type, r.status, r.rating, r.followup_rating,
         CASE WHEN r.allotted_minutes IS NULL OR r.duration_minutes IS NULL THEN NULL ELSE r.duration_minutes <= r.allotted_minutes END AS on_time,
         count(*)::integer AS tasks,
         coalesce(sum(coalesce(r.type_stars, 0) + coalesce(r.difficulty_stars, 0)) FILTER (WHERE r.type_stars IS NOT NULL OR r.difficulty_stars IS NOT NULL), 0) AS stars,
         (count(*) FILTER (WHERE r.type_stars IS NOT NULL OR r.difficulty_stars IS NOT NULL))::integer AS starred
  FROM public.worker_work_reports r
  CROSS JOIN LATERAL unnest(ARRAY[r.worker_id] || CASE WHEN r.credit_participants THEN r.participant_ids ELSE '{}'::uuid[] END) AS w(credited)
  WHERE r.status IN ('pending', 'approved', 'rejected')
    AND r.completed_at >= p_from AND r.completed_at < p_to
  GROUP BY 1, 2, 3, 4, 5, 6, 7
  ORDER BY 1, 2, 3, 4, 5, 6, 7;
$$;
REVOKE ALL ON FUNCTION public.evaluation_task_buckets(timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.evaluation_task_buckets(timestamptz, timestamptz) TO service_role;

-- ── 5. One task of a type per vehicle per Riyadh day ────────────────────────
-- From 2026-12-19 (Riyadh) on; earlier rows are not checked (they hold 94 duplicate groups).
CREATE UNIQUE INDEX IF NOT EXISTS worker_work_reports_vehicle_type_day_idx
  ON public.worker_work_reports (vehicle_id, task_type, ((created_at AT TIME ZONE 'Asia/Riyadh')::date))
  WHERE status <> 'cancelled' AND vehicle_id IS NOT NULL AND task_type IS NOT NULL
    AND created_at >= TIMESTAMPTZ '2026-12-19 00:00:00+03';

-- ── 6. The Workers' car wash directory is removed ───────────────────────────
DROP TABLE IF EXISTS public.car_washes;
DROP FUNCTION IF EXISTS public.car_washes_touch();

COMMIT;

NOTIFY pgrst, 'reload schema';

-- Rollback (the car_washes rows cannot be restored; re-running 20261215100000 recreates an empty table):
--   BEGIN;
--   DROP INDEX IF EXISTS public.worker_work_reports_vehicle_type_day_idx;
--   restore evaluation_task_buckets() from 20261219120000;
--   DROP TRIGGER IF EXISTS worker_work_reports_credit_participants ON public.worker_work_reports;
--   DROP FUNCTION IF EXISTS public.worker_work_reports_credit_participants();
--   DROP INDEX IF EXISTS public.worker_work_reports_credited_idx;
--   ALTER TABLE public.worker_work_reports DROP COLUMN IF EXISTS credit_participants;
--   restore admin_communication_role_allowed() / admin_communication_pair_allowed() from 20261217130000
--     and branch_options() from 20261205230000;
--   restore audit_events_actor_role_check without 'Car Wash' (only once no event carries it);
--   COMMIT;
