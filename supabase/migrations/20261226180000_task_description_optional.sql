-- A Worker's task no longer needs a description (user request 2026-12-26): neither written nor recorded.
--
-- The rest of worker_work_reports_new_task is unchanged. A vehicle is now required for every new task type; the server
-- checks that (`parseStartInput`), and this constraint keeps its older rule for "other" and added types on purpose: the
-- app version before this one still starts them without a vehicle, and tasks already started that way must stay valid.
--
-- EFFECT ON EXISTING DATA: none; the rule only becomes looser. Works with the app version before this one.
-- Safe to re-run. Rollback: end of file.

BEGIN;

ALTER TABLE public.worker_work_reports DROP CONSTRAINT IF EXISTS worker_work_reports_new_task;
ALTER TABLE public.worker_work_reports ADD CONSTRAINT worker_work_reports_new_task CHECK (
  started_at IS NULL OR (
    task_type IS NOT NULL
    AND (vehicle_id IS NOT NULL OR task_type NOT IN ('standard_wash', 'deep_wash', 'vehicle_pickup', 'vehicle_delivery', 'vehicle_transfer', 'refueling'))
  )
);

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261226180000', 'task_description_optional') ON CONFLICT DO NOTHING;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Rollback (fails while a task without a description exists):
--   BEGIN;
--   ALTER TABLE public.worker_work_reports DROP CONSTRAINT worker_work_reports_new_task;
--   ALTER TABLE public.worker_work_reports ADD CONSTRAINT worker_work_reports_new_task CHECK (started_at IS NULL OR (task_type IS NOT NULL AND (title IS NOT NULL OR voice_path IS NOT NULL) AND (vehicle_id IS NOT NULL OR task_type NOT IN ('standard_wash', 'deep_wash', 'vehicle_pickup', 'vehicle_delivery', 'vehicle_transfer', 'refueling'))));
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261226180000';
--   NOTIFY pgrst, 'reload schema';
--   COMMIT;
