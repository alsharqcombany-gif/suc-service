-- Fix: let the server role run the helper functions used by worker-task
-- constraints and triggers.
--
-- Found on 2026-12-09 during browser testing of "Tasks and Evaluations":
-- these functions were revoked from PUBLIC (which also removed the only
-- EXECUTE grant service_role had), but CHECK constraints and SECURITY INVOKER
-- trigger functions run them as the writing role. Every write by the app
-- (service_role) therefore failed with 42501 "permission denied for function":
--   * worker_car_wash_names_valid  — CHECK worker_work_reports_car_wash
--     (every insert/update of worker_work_reports: starting, finishing,
--     cancelling, and reviewing tasks), migration 20261209100000;
--   * worker_task_min_photos       — called by worker_work_reports_guard_update
--     when a task is finished, migration 20261209100000;
--   * worker_task_type_names_valid — CHECK worker_task_types_custom (adding or
--     renaming a task type), migration 20261209140000.
-- Earlier rolled-back tests ran as postgres and did not exercise this.
--
-- Grants EXECUTE to service_role only; anon and authenticated stay revoked.
-- Safe to re-run. Rollback: REVOKE EXECUTE ... FROM service_role (restores the failure).

BEGIN;
GRANT EXECUTE ON FUNCTION public.worker_car_wash_names_valid(text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.worker_task_min_photos(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.worker_task_type_names_valid(jsonb) TO service_role;
COMMIT;
