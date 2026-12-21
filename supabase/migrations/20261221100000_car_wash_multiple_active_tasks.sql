-- Car Wash accounts may keep more than one wash task in progress at a time.
-- Other roles retain the one active task rule, including the existing priority pause flow.

BEGIN;

-- Keep database-level uniqueness for every other role, including concurrent inserts.
-- Car Wash reports have credit_participants set by the existing database trigger.
DROP INDEX IF EXISTS public.worker_work_reports_one_active_idx;
DROP INDEX IF EXISTS public.worker_work_reports_one_priority_idx;
CREATE UNIQUE INDEX worker_work_reports_one_active_idx
  ON public.worker_work_reports (worker_id)
  WHERE status = 'in_progress' AND interrupts IS NULL AND NOT credit_participants;
CREATE UNIQUE INDEX worker_work_reports_one_priority_idx
  ON public.worker_work_reports (worker_id)
  WHERE status = 'in_progress' AND interrupts IS NOT NULL AND NOT credit_participants;

CREATE OR REPLACE FUNCTION public.worker_work_reports_one_active()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('suc-active-task'), hashtext(NEW.worker_id::text));

  -- Car Wash tasks are independent work cards; they do not acquire the task-only lock.
  IF EXISTS (
    SELECT 1 FROM auth.users u
    WHERE u.id = NEW.worker_id AND lower(u.raw_app_meta_data ->> 'role') = 'carwash'
  ) THEN
    RETURN NEW;
  END IF;

  SELECT r.id INTO NEW.interrupts FROM public.worker_work_reports r
   WHERE r.worker_id = NEW.worker_id AND r.status = 'in_progress' AND r.interrupts IS NULL
     AND public.work_report_paused(r.id) AND NOT public.work_priority_open(r.id);

  IF NEW.interrupts IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM public.person_task_lock(NEW.worker_id) l WHERE l.id <> NEW.interrupts)
       OR EXISTS (SELECT 1 FROM public.worker_work_reports r WHERE r.worker_id = NEW.worker_id AND r.status = 'in_progress' AND r.interrupts IS NOT NULL) THEN
      RAISE EXCEPTION 'suc:active_task' USING ERRCODE = 'P0001';
    END IF;
  ELSIF EXISTS (SELECT 1 FROM public.worker_work_reports r WHERE r.worker_id = NEW.worker_id AND r.status = 'in_progress') THEN
    RAISE EXCEPTION 'suc:active_task' USING ERRCODE = 'P0001';
  ELSE
    PERFORM public.active_task_guard(NEW.worker_id, NULL);
  END IF;

  RETURN NEW;
END;
$$;

COMMIT;
