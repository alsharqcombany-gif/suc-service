-- Uploaded image retention: 90 days (user decision 2026-12-19).
--
-- Every image uploaded by staff (any account: workers, the car wash, supervisors, follow-up,
-- admins) is deleted from Storage 90 days after it was uploaded:
--   maintenance-photos   public.maintenance_photos.storage_path          (card photos)
--   worker-work-photos   public.worker_work_photos.path                  (task before/after photos)
--                        public.worker_work_reports.photo_path           (legacy single report photo)
--   support-attachments  public.support_ticket_attachments.storage_path  (ticket images)
--   communication-attachments  public.messages.attachment_path where attachment_kind = 'image'
-- Not images, so not touched: voice notes (worker-work-voice, voice messages).
--
-- The rows stay: they are business records (a task still had 3 "after" photos, a message still
-- carried an image) and several are protected (grants, update triggers, an image-only message
-- needs its attachment columns). Only the FILE is deleted. Pages already show a placeholder
-- when a file cannot be signed.
--
-- Postgres cannot delete Storage files (Supabase blocks DELETE on storage.objects; the bytes live
-- outside the database), so the deletion runs in the app with the Storage API:
-- GET /api/cron/image-retention, daily (vercel.json), src/features/retention/images.ts.
-- The database side only:
--   image_retention_candidates(limit)   expired files not yet deleted (reads the setting)
--   mark_images_purged(bucket, paths)   records files the app has deleted (idempotent)
--   record_image_retention_run(...)     run log for the Developer dashboard (maintenance_job_runs)
-- All three are SECURITY DEFINER, executable by service_role only, and cannot change business rows.
--
-- Safe to re-run. Requires 20261216120000 (retention_settings, maintenance_job_runs).
-- Rollback (the deleted files cannot be restored; restore from a Storage backup if needed):
--   BEGIN;
--   DROP FUNCTION public.image_retention_candidates(integer);
--   DROP FUNCTION public.mark_images_purged(text, text[]);
--   DROP FUNCTION public.record_image_retention_run(text, timestamptz, jsonb, text);
--   DROP TABLE public.purged_images;
--   DELETE FROM public.retention_settings WHERE key = 'uploaded_images';
--   COMMIT;
--   and remove the cron entry from vercel.json.

BEGIN;

INSERT INTO public.retention_settings (key, days, description)
VALUES ('uploaded_images', 90, 'Uploaded image files (photos, ticket and message images); their records are kept')
ON CONFLICT (key) DO NOTHING;

-- Ledger of deleted files: (bucket, path) of every file the retention job removed.
CREATE TABLE IF NOT EXISTS public.purged_images (
  bucket     text        NOT NULL CHECK (bucket IN ('maintenance-photos', 'worker-work-photos', 'support-attachments', 'communication-attachments')),
  path       text        NOT NULL CHECK (char_length(path) BETWEEN 1 AND 300),
  purged_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bucket, path)
);
ALTER TABLE public.purged_images ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purged_images FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.purged_images FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.purged_images TO service_role;

-- Range reads by upload time.
CREATE INDEX IF NOT EXISTS maintenance_photos_created_idx ON public.maintenance_photos (created_at);
CREATE INDEX IF NOT EXISTS worker_work_photos_created_idx ON public.worker_work_photos (created_at);
CREATE INDEX IF NOT EXISTS worker_work_reports_created_idx ON public.worker_work_reports (created_at);
CREATE INDEX IF NOT EXISTS support_ticket_attachments_created_idx ON public.support_ticket_attachments (created_at);
CREATE INDEX IF NOT EXISTS messages_image_created_idx ON public.messages (created_at) WHERE attachment_kind = 'image';

-- Expired image files that are not deleted yet, oldest first.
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

-- Records files the app has deleted from Storage. Only paths that really are expired images are accepted.
CREATE OR REPLACE FUNCTION public.mark_images_purged(p_bucket text, p_paths text[])
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_n integer;
BEGIN
  INSERT INTO public.purged_images (bucket, path)
  SELECT c.bucket, c.path FROM public.image_retention_candidates(1000) c
  WHERE c.bucket = p_bucket AND c.path = ANY (coalesce(p_paths, ARRAY[]::text[]))
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;

-- Run log (job "image_retention"), like record_backup_run: no general INSERT grant on the log.
CREATE OR REPLACE FUNCTION public.record_image_retention_run(p_status text, p_started_at timestamptz, p_details jsonb, p_error text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_status NOT IN ('succeeded', 'failed') THEN RAISE EXCEPTION 'invalid status %', p_status USING ERRCODE = '22023'; END IF;
  INSERT INTO public.maintenance_job_runs (job, started_at, finished_at, status, details, error)
  VALUES ('image_retention', coalesce(p_started_at, pg_catalog.now()), pg_catalog.now(), p_status, coalesce(p_details, '{}'::jsonb), left(p_error, 2000));
END;
$$;

REVOKE ALL ON FUNCTION public.image_retention_candidates(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mark_images_purged(text, text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_image_retention_run(text, timestamptz, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.image_retention_candidates(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.mark_images_purged(text, text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.record_image_retention_run(text, timestamptz, jsonb, text) TO service_role;

COMMIT;
