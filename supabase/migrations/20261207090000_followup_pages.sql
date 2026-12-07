-- Follow-up Department pages: live camera access and worker work reports.
--
-- Requested by the user on 2026-12-07 ("configure the remaining Follow-up
-- pages and link them to database tables"). User decisions:
--   * Follow-up Trips has full parity with Admin Trips (live map, detail,
--     notes, movement history, geofences, and the live camera). The app grants
--     `tracking:manage` to Follow-up; this migration lets Follow-up watch the
--     live camera channel (Realtime RLS).
--   * Worker Evaluation is a full workflow: a Worker records completed work
--     with one photo; Follow-up approves or rejects it once (final decision),
--     with an optional note, as in the Follow-up prototype
--     (prime-branch-design/new dash/index.html, #worker-reviews-page).
--
-- Access model (unchanged): the new table is server-only (RLS forced, no
-- policies, service_role only). The app authorizes `work:submit` (Worker) and
-- `work:review` (Follow-up) and scopes every query. The photo bucket is
-- private with no storage.objects policies; viewing uses signed URLs.
--
-- Safe to re-run. Requires 20261205220000 (vehicles), 20261206290000 (live
-- camera). Rollback: see the end of this file.

BEGIN;

-- ── Live camera: Follow-up may watch (Admin, Follow-up, Developer) ──────────
CREATE OR REPLACE FUNCTION public.live_camera_can_view(p_topic text)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT auth.uid() IS NOT NULL
    AND p_topic ~ '^live-camera:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    AND (SELECT public.request_app_role()) IN ('admin', 'followup', 'developer');
$$;
REVOKE ALL ON FUNCTION public.live_camera_can_view(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.live_camera_can_view(text) TO authenticated;

-- ── Worker work reports ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.worker_work_reports (
  id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  worker_id           uuid        NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  vehicle_id          uuid        REFERENCES public.vehicles (id) ON DELETE RESTRICT,
  title               text        NOT NULL CHECK (title = btrim(title) AND char_length(title) BETWEEN 2 AND 150),
  difficulty          text        NOT NULL CHECK (difficulty IN ('easy', 'medium', 'hard')),
  duration_minutes    integer     NOT NULL CHECK (duration_minutes BETWEEN 1 AND 1440),
  completed_at        timestamptz NOT NULL,
  notes               text        CHECK (notes IS NULL OR char_length(notes) BETWEEN 1 AND 1000),
  photo_path          text        NOT NULL UNIQUE CHECK (char_length(photo_path) BETWEEN 10 AND 300),
  photo_content_type  text        NOT NULL CHECK (photo_content_type IN ('image/jpeg', 'image/png', 'image/webp')),
  photo_size_bytes    integer     NOT NULL CHECK (photo_size_bytes BETWEEN 1 AND 5242880),
  status              text        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  review_note         text        CHECK (review_note IS NULL OR char_length(review_note) BETWEEN 1 AND 500),
  reviewed_by         uuid        REFERENCES auth.users (id) ON DELETE RESTRICT,
  reviewed_at         timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT worker_work_reports_review_pair CHECK (
    (status = 'pending') = (reviewed_by IS NULL)
    AND (reviewed_by IS NULL) = (reviewed_at IS NULL)
    AND (status <> 'pending' OR review_note IS NULL)
  ),
  -- Work is recorded after it is done (small allowance for clock skew).
  CONSTRAINT worker_work_reports_completed_past CHECK (completed_at <= created_at + interval '5 minutes')
);
CREATE INDEX IF NOT EXISTS worker_work_reports_worker_idx ON public.worker_work_reports (worker_id, created_at DESC);
CREATE INDEX IF NOT EXISTS worker_work_reports_pending_idx ON public.worker_work_reports (created_at) WHERE status = 'pending';

-- The decision is final: only pending → approved/rejected, and only the
-- review columns change. Nothing else is ever updated.
CREATE OR REPLACE FUNCTION public.worker_work_reports_guard_update()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'work report % is already reviewed', OLD.id USING ERRCODE = '23514';
  END IF;
  IF NEW.status = 'pending'
     OR (NEW.id, NEW.worker_id, NEW.vehicle_id, NEW.title, NEW.difficulty, NEW.duration_minutes, NEW.completed_at,
         NEW.notes, NEW.photo_path, NEW.photo_content_type, NEW.photo_size_bytes, NEW.created_at)
        IS DISTINCT FROM
        (OLD.id, OLD.worker_id, OLD.vehicle_id, OLD.title, OLD.difficulty, OLD.duration_minutes, OLD.completed_at,
         OLD.notes, OLD.photo_path, OLD.photo_content_type, OLD.photo_size_bytes, OLD.created_at) THEN
    RAISE EXCEPTION 'only a review decision may change a work report' USING ERRCODE = '23514';
  END IF;
  IF NEW.reviewed_by = OLD.worker_id THEN
    RAISE EXCEPTION 'a worker cannot review their own work' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER worker_work_reports_guard_update
  BEFORE UPDATE ON public.worker_work_reports
  FOR EACH ROW EXECUTE FUNCTION public.worker_work_reports_guard_update();
REVOKE ALL ON FUNCTION public.worker_work_reports_guard_update() FROM PUBLIC, anon, authenticated;

ALTER TABLE public.worker_work_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.worker_work_reports FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.worker_work_reports FROM PUBLIC, anon, authenticated;
-- No DELETE: reports and decisions are kept (retention is an open question).
GRANT SELECT, INSERT, UPDATE ON public.worker_work_reports TO service_role;
-- Supabase default privileges also grant TRUNCATE/TRIGGER/REFERENCES; keep only what the app uses.
REVOKE DELETE, TRUNCATE, TRIGGER, REFERENCES ON public.worker_work_reports FROM service_role;

-- Private bucket; no storage.objects policies, so only the service role
-- (server, after a permission check) can read or write.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('worker-work-photos', 'worker-work-photos', false, 5242880, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;

COMMIT;

-- Rollback (drops all work reports and decisions; empty the bucket from the
-- dashboard before removing it):
--   BEGIN;
--   DROP TABLE public.worker_work_reports;
--   DROP FUNCTION public.worker_work_reports_guard_update();
--   DELETE FROM storage.buckets WHERE id = 'worker-work-photos';
--   -- Restore Admin/Developer-only live camera viewing:
--   CREATE OR REPLACE FUNCTION public.live_camera_can_view(p_topic text) RETURNS boolean
--   LANGUAGE sql STABLE SET search_path = '' AS $$
--     SELECT auth.uid() IS NOT NULL
--       AND p_topic ~ '^live-camera:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
--       AND (SELECT public.request_app_role()) IN ('admin', 'developer');
--   $$;
--   COMMIT;
