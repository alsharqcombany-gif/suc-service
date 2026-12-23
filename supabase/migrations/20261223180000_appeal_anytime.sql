-- A Worker may always appeal any evaluation of their own task (user decision 2026-12-23).
--
-- Replaces the limits of 20261223110000: no points / stars threshold, no 7-day limit, no one-a-week limit, and
-- the same evaluation may be appealed again once the earlier appeal is closed. What stays: only a Worker
-- credited with the task, only an evaluated task, and one OPEN appeal per task (work_report_appeals_one_open).
--
-- appeal_settings, appeal_rules() and appeal_settings_set() are no longer used by the app; they are left in place
-- so that an app version deployed before this change keeps working. No data is changed.
-- Requires 20261223110000. Safe to re-run. Rollback: end of file.

BEGIN;

ALTER TABLE public.work_report_appeals DROP CONSTRAINT IF EXISTS work_report_appeals_week;
-- The constraint's index also served look-ups by Worker (and the foreign key).
CREATE INDEX IF NOT EXISTS work_report_appeals_worker_idx ON public.work_report_appeals (worker_id, created_at DESC);

-- Why p_worker may not appeal p_report now ('ok' when they may). p_now is kept for the signature only.
CREATE OR REPLACE FUNCTION public.appeal_refusal(p_report uuid, p_worker uuid, p_now timestamptz DEFAULT now())
RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_report public.worker_work_reports;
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
  IF EXISTS (SELECT 1 FROM public.work_report_appeals a WHERE a.report_id = p_report AND a.status = 'open') THEN
    RETURN 'alreadyAppealed';
  END IF;
  RETURN 'ok';
END;
$$;
REVOKE ALL ON FUNCTION public.appeal_refusal(uuid, uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.appeal_refusal(uuid, uuid, timestamptz) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Rollback: re-create appeal_refusal from 20261223110000, then
--   DROP INDEX public.work_report_appeals_worker_idx;
--   ALTER TABLE public.work_report_appeals ADD CONSTRAINT work_report_appeals_week UNIQUE (worker_id, week_start);
--   (fails while a Worker has two appeals in one week: those must be resolved first).
