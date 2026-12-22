-- Fault reports from a Worker's task: «اكتشاف عطل» (user request and decisions 2026-12-22).
--
-- Decided by the user:
--   * A fourth button on the Worker's task in progress, "Fault detected": after "Are you sure?", the Worker picks a
--     fault-report category, writes a description, and may add photos or a voice recording. The vehicle is handed
--     to the Maintenance Supervisor, who gets a warning about it.
--   * The categories are a new list, separate from the maintenance-card fault categories, managed by the Admin. Each
--     category sets the warning's level: critical (repeating alarm until acknowledged) or normal (one notification).
--   * Per task type, the Admin chooses what happens to the task: "transfer" (the task ends as transferred to
--     maintenance, is locked, and the Worker is free for another task) or "continue" (the task stays in progress).
--   * The Supervisor opens a maintenance card from the warning by hand; nothing changes on the vehicle until then.
--
-- Chosen in implementation (not stated by the user):
--   * A transferred task is stored as status 'cancelled' with this report pointing at it (report_id, transferred).
--     The app shows it as "Transferred to maintenance". This leaves worker_work_reports_guard_update() unchanged.
--   * One report per task. The warning goes to the vehicle's branch supervisor (branches.supervisor_id), else to the
--     vehicle's own supervisor; with neither, the report is still kept and listed.
--   * Task types start on "continue"; categories start empty (the Admin adds them).
--
-- Access: every table is server-only (RLS forced, no grants). The app authorizes first (`work:submit` for the
-- reporting Worker, `maintenance:manage` for the Supervisor, `fault-types:manage` for the Admin); the create
-- function is granted to service_role only and checks the task's owner and state itself.
-- Photos: bucket worker-work-photos (90-day image retention, added below); voice: worker-work-voice (kept).
--
-- Requires 20261220220000 (statuses), 20261219220000 (image retention), 20261222200000 (notification entities).
-- Apply BEFORE deploying the app version that uses it; the version before ignores everything here.
-- Safe to re-run. Rollback: end of file.

BEGIN;

-- ── 1. Categories ───────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.vehicle_fault_categories (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  names       jsonb       NOT NULL CHECK (public.worker_task_type_names_valid(names)),
  level       text        NOT NULL CHECK (level IN ('critical', 'normal')),
  hidden      boolean     NOT NULL DEFAULT false,
  created_by  uuid        REFERENCES auth.users (id) ON DELETE SET NULL,
  updated_by  uuid        REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE OR REPLACE TRIGGER vehicle_fault_categories_set_updated_at
  BEFORE UPDATE ON public.vehicle_fault_categories FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
ALTER TABLE public.vehicle_fault_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vehicle_fault_categories FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.vehicle_fault_categories FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.vehicle_fault_categories TO service_role;

-- ── 2. What a task type does when a fault is reported ───────────────────────
ALTER TABLE public.worker_task_types ADD COLUMN IF NOT EXISTS fault_action text NOT NULL DEFAULT 'continue';
ALTER TABLE public.worker_task_types DROP CONSTRAINT IF EXISTS worker_task_types_fault_action_check;
ALTER TABLE public.worker_task_types ADD CONSTRAINT worker_task_types_fault_action_check CHECK (fault_action IN ('transfer', 'continue'));

-- ── 3. Reports and their photos ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.vehicle_fault_reports (
  id                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_id         uuid        NOT NULL REFERENCES public.vehicles (id) ON DELETE RESTRICT,
  -- The vehicle's branch when reported (branch isolation of the Supervisor's list).
  branch_id          uuid        NOT NULL REFERENCES public.branches (id) ON DELETE RESTRICT,
  report_id          uuid        REFERENCES public.worker_work_reports (id) ON DELETE SET NULL,
  reporter_id        uuid        NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  category_id        uuid        NOT NULL REFERENCES public.vehicle_fault_categories (id) ON DELETE RESTRICT,
  -- Copied when reported: renaming or re-levelling a category later does not change past reports.
  category_names     jsonb       NOT NULL,
  level              text        NOT NULL CHECK (level IN ('critical', 'normal')),
  description        text        NOT NULL CHECK (description = btrim(description) AND char_length(description) BETWEEN 2 AND 1000),
  voice_path         text        UNIQUE,
  voice_content_type text,
  voice_size_bytes   integer     CHECK (voice_size_bytes IS NULL OR voice_size_bytes BETWEEN 1 AND 5242880),
  -- The task ended as transferred to maintenance (its type's fault_action was 'transfer').
  transferred        boolean     NOT NULL DEFAULT false,
  -- Who was warned (null: the branch and the vehicle had no supervisor).
  supervisor_id      uuid        REFERENCES auth.users (id) ON DELETE SET NULL,
  -- The maintenance card the Supervisor opened (or linked) for it; null = still open.
  card_id            uuid        REFERENCES public.maintenance_cards (id) ON DELETE SET NULL,
  linked_by          uuid        REFERENCES auth.users (id) ON DELETE SET NULL,
  linked_at          timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT vehicle_fault_reports_voice CHECK ((voice_path IS NULL) = (voice_content_type IS NULL) AND (voice_path IS NULL) = (voice_size_bytes IS NULL)),
  CONSTRAINT vehicle_fault_reports_link CHECK ((card_id IS NULL) OR (linked_at IS NOT NULL))
);
-- One report per task.
CREATE UNIQUE INDEX IF NOT EXISTS vehicle_fault_reports_task_key ON public.vehicle_fault_reports (report_id) WHERE report_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS vehicle_fault_reports_open_idx ON public.vehicle_fault_reports (branch_id, created_at DESC) WHERE card_id IS NULL;
CREATE INDEX IF NOT EXISTS vehicle_fault_reports_vehicle_idx ON public.vehicle_fault_reports (vehicle_id, created_at DESC);
CREATE INDEX IF NOT EXISTS vehicle_fault_reports_card_idx ON public.vehicle_fault_reports (card_id) WHERE card_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS vehicle_fault_reports_category_idx ON public.vehicle_fault_reports (category_id);
ALTER TABLE public.vehicle_fault_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vehicle_fault_reports FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.vehicle_fault_reports FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.vehicle_fault_reports TO service_role;

CREATE TABLE IF NOT EXISTS public.vehicle_fault_photos (
  id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  fault_id     uuid        NOT NULL REFERENCES public.vehicle_fault_reports (id) ON DELETE CASCADE,
  path         text        NOT NULL UNIQUE,
  content_type text        NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
  size_bytes   integer     NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS vehicle_fault_photos_fault_idx ON public.vehicle_fault_photos (fault_id, created_at);
CREATE INDEX IF NOT EXISTS vehicle_fault_photos_created_idx ON public.vehicle_fault_photos (created_at);
ALTER TABLE public.vehicle_fault_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vehicle_fault_photos FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.vehicle_fault_photos FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.vehicle_fault_photos TO service_role;

-- At most 10 photos per report (mirror of FAULT_PHOTOS_MAX), counted under a lock on the report.
CREATE OR REPLACE FUNCTION public.vehicle_fault_photos_limit()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.vehicle_fault_reports r WHERE r.id = NEW.fault_id FOR UPDATE;
  IF (SELECT count(*) FROM public.vehicle_fault_photos p WHERE p.fault_id = NEW.fault_id) >= 10 THEN
    RAISE EXCEPTION 'suc:too_many_photos' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.vehicle_fault_photos_limit() FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE TRIGGER vehicle_fault_photos_limit
  BEFORE INSERT ON public.vehicle_fault_photos FOR EACH ROW EXECUTE FUNCTION public.vehicle_fault_photos_limit();

-- ── 4. Notifications may point at a report ──────────────────────────────────
ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_entity_type_check;
ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_entity_type_check CHECK (entity_type IN ('branch', 'vehicle', 'maintenance_card', 'trip', 'support_ticket', 'assigned_task', 'wallet_entry', 'inventory_item', 'vehicle_fault'));

-- ── 5. Reporting, in one transaction ────────────────────────────────────────
-- The Worker's own task in progress, on a vehicle, not paused; a visible category. Ends the task when its type
-- says "transfer" (through the guard trigger: in_progress → cancelled), and warns the supervisor: urgent for a
-- critical category (the app sounds the repeating alarm), normal otherwise. Errors: suc:not_found, suc:not_active,
-- suc:no_vehicle, suc:on_hold, suc:category, suc:already_reported.
CREATE OR REPLACE FUNCTION public.vehicle_fault_report_create(
  p_reporter uuid, p_report uuid, p_category uuid, p_description text,
  p_voice_path text DEFAULT NULL, p_voice_content_type text DEFAULT NULL, p_voice_size integer DEFAULT NULL
)
RETURNS TABLE (fault_id uuid, transferred boolean, supervisor_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_task record;
  v_category record;
  v_branch uuid;
  v_plate text;
  v_supervisor uuid;
  v_action text;
  v_fault uuid;
BEGIN
  SELECT r.id, r.worker_id, r.status, r.vehicle_id, r.task_type INTO v_task
    FROM public.worker_work_reports r WHERE r.id = p_report FOR UPDATE;
  IF NOT FOUND OR v_task.worker_id IS DISTINCT FROM p_reporter THEN
    RAISE EXCEPTION 'suc:not_found' USING ERRCODE = 'P0001';
  END IF;
  IF v_task.status <> 'in_progress' THEN
    RAISE EXCEPTION 'suc:not_active' USING ERRCODE = 'P0001';
  END IF;
  IF v_task.vehicle_id IS NULL THEN
    RAISE EXCEPTION 'suc:no_vehicle' USING ERRCODE = 'P0001';
  END IF;
  IF public.work_report_paused(p_report) THEN
    RAISE EXCEPTION 'suc:on_hold' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM public.vehicle_fault_reports f WHERE f.report_id = p_report) THEN
    RAISE EXCEPTION 'suc:already_reported' USING ERRCODE = 'P0001';
  END IF;

  SELECT c.id, c.names, c.level INTO v_category FROM public.vehicle_fault_categories c WHERE c.id = p_category AND NOT c.hidden;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'suc:category' USING ERRCODE = 'P0001';
  END IF;

  SELECT v.branch_id, v.plate_number, coalesce(b.supervisor_id, v.supervisor_id) INTO v_branch, v_plate, v_supervisor
    FROM public.vehicles v JOIN public.branches b ON b.id = v.branch_id WHERE v.id = v_task.vehicle_id;
  SELECT coalesce(t.fault_action, 'continue') INTO v_action FROM public.worker_task_types t WHERE t.key = v_task.task_type;
  v_action := coalesce(v_action, 'continue');

  INSERT INTO public.vehicle_fault_reports (vehicle_id, branch_id, report_id, reporter_id, category_id, category_names, level, description,
                                            voice_path, voice_content_type, voice_size_bytes, transferred, supervisor_id)
  VALUES (v_task.vehicle_id, v_branch, p_report, p_reporter, v_category.id, v_category.names, v_category.level, p_description,
          p_voice_path, p_voice_content_type, p_voice_size, v_action = 'transfer', v_supervisor)
  RETURNING id INTO v_fault;

  IF v_action = 'transfer' THEN
    UPDATE public.worker_work_reports SET status = 'cancelled' WHERE id = p_report;
  END IF;

  -- The app words the notification from entity_type; the title keeps the plate, the body the description.
  IF v_supervisor IS NOT NULL AND v_supervisor <> p_reporter THEN
    INSERT INTO public.notifications (recipient_id, category, priority, title, body, entity_type, entity_id)
    VALUES (v_supervisor, 'maintenance', CASE WHEN v_category.level = 'critical' THEN 'urgent' ELSE 'normal' END,
            left(v_plate, 200), left(p_description, 2000), 'vehicle_fault', v_fault);
  END IF;

  RETURN QUERY SELECT v_fault, v_action = 'transfer', v_supervisor;
END;
$$;
REVOKE ALL ON FUNCTION public.vehicle_fault_report_create(uuid, uuid, uuid, text, text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.vehicle_fault_report_create(uuid, uuid, uuid, text, text, text, integer) TO service_role;

-- ── 6. Image retention: report photos expire like every other uploaded image ─
CREATE OR REPLACE FUNCTION public.image_retention_candidates(p_limit integer DEFAULT 500)
RETURNS TABLE (bucket text, path text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_days integer;
  v_cutoff timestamptz;
BEGIN
  SELECT s.days INTO v_days FROM public.retention_settings s WHERE s.key = 'uploaded_images';
  v_cutoff := pg_catalog.now() - pg_catalog.make_interval(days => coalesce(v_days, 90));
  RETURN QUERY
  WITH expired AS (
    SELECT 'maintenance-photos'::text AS b, p.storage_path AS p, p.created_at AS t FROM public.maintenance_photos p WHERE p.created_at < v_cutoff
    UNION ALL SELECT 'worker-work-photos', w.path, w.created_at FROM public.worker_work_photos w WHERE w.created_at < v_cutoff
    UNION ALL SELECT 'worker-work-photos', r.photo_path, r.created_at FROM public.worker_work_reports r WHERE r.created_at < v_cutoff AND r.photo_path IS NOT NULL
    UNION ALL SELECT 'worker-work-photos', f.path, f.created_at FROM public.vehicle_fault_photos f WHERE f.created_at < v_cutoff
    UNION ALL SELECT 'support-attachments', a.storage_path, a.created_at FROM public.support_ticket_attachments a WHERE a.created_at < v_cutoff
    UNION ALL SELECT 'communication-attachments', m.attachment_path, m.created_at FROM public.messages m WHERE m.attachment_kind = 'image' AND m.created_at < v_cutoff
  )
  SELECT e.b, e.p FROM expired e
  WHERE NOT EXISTS (SELECT 1 FROM public.purged_images x WHERE x.bucket = e.b AND x.path = e.p)
  GROUP BY e.b, e.p
  ORDER BY min(e.t)
  LIMIT greatest(1, least(coalesce(p_limit, 500), 1000));
END;
$$;

COMMIT;

-- Rollback (drops every fault report, its photos' records and the setting; files stay in Storage):
--   BEGIN;
--   restore image_retention_candidates() from 20261219220000_image_retention.sql;
--   DELETE FROM public.notifications WHERE entity_type = 'vehicle_fault';
--   ALTER TABLE public.notifications DROP CONSTRAINT notifications_entity_type_check,
--     ADD CONSTRAINT notifications_entity_type_check CHECK (entity_type IN ('branch', 'vehicle', 'maintenance_card', 'trip', 'support_ticket', 'assigned_task', 'wallet_entry', 'inventory_item'));
--   DROP FUNCTION IF EXISTS public.vehicle_fault_report_create(uuid, uuid, uuid, text, text, text, integer);
--   DROP TABLE IF EXISTS public.vehicle_fault_photos;
--   DROP FUNCTION IF EXISTS public.vehicle_fault_photos_limit();
--   DROP TABLE IF EXISTS public.vehicle_fault_reports;
--   DROP TABLE IF EXISTS public.vehicle_fault_categories;
--   ALTER TABLE public.worker_task_types DROP CONSTRAINT IF EXISTS worker_task_types_fault_action_check, DROP COLUMN IF EXISTS fault_action;
--   COMMIT;
-- Tasks ended as transferred stay 'cancelled'.
