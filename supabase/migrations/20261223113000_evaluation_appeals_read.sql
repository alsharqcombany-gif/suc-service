-- Appeals (M3, 2026-12-22): the app reads the appeals with the service role (the Worker's task rows, the Admin's
-- queue, the notifications feed), as it reads work_task_holds. Read only: every change still goes through the
-- appeal_* functions. The history tables stay unreadable (nothing in the app reads them yet).
BEGIN;

GRANT SELECT ON public.work_report_appeals TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Rollback:
-- REVOKE SELECT ON public.work_report_appeals FROM service_role;
