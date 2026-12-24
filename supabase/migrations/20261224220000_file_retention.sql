-- Photos and voice recordings are deleted 90 days after their real upload (user decisions 2026-12-19, 2026-12-22, 2026-12-24).
--
-- Replaces the image job of 20261219220000, which read the date in each photo's record. Records loaded with older dates
-- made it select files uploaded days ago. The age is now the file's own upload time in Storage (storage.objects.created_at).
--
-- Photos   maintenance-photos          maintenance_photos
--          worker-work-photos          worker_work_photos, worker_work_reports.photo_path, vehicle_fault_photos
--          support-attachments         support_ticket_attachments
--          communication-attachments   messages with an image
-- Voice    worker-work-voice           worker_work_reports.voice_path and final_voice_path, work_task_holds, vehicle_fault_reports
--          communication-attachments   messages with a recording
-- Never    bank invoices, profile pictures, task type pictures, and any file no record above points to.
--
-- Only the FILE goes. No business row is changed or deleted; every deleted file stays listed in file_deletions.
-- The app deletes through the Storage API (GET /api/cron/file-retention) and only while its own switch for that kind is on:
--   1. file_retention_begin   picks files that are due NOW and writes them down first
--   2. the app deletes them
--   3. file_retention_done    marks only files that are really gone; the rest is tried again on the next run
-- file_retention_list only reads: the dry run and the preview shown to the Developer.
--
-- The old image_retention_candidates() now returns nothing, so an app version from before this one cannot delete a photo
-- even if CRON_SECRET is set.
--
-- EFFECT ON EXISTING DATA: none. Deletes nothing by itself. Safe to re-run. Rollback: end of file.

BEGIN;

INSERT INTO public.retention_settings (key, days, description)
VALUES ('uploaded_voice', 90, 'Voice recording files (tasks, pauses, faults, chat); their records are kept')
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.file_deletions (
  bucket       text        NOT NULL CHECK (bucket IN ('maintenance-photos', 'worker-work-photos', 'worker-work-voice', 'support-attachments', 'communication-attachments')),
  path         text        NOT NULL CHECK (char_length(path) BETWEEN 1 AND 1024),
  kind         text        NOT NULL CHECK (kind IN ('photo', 'voice')),
  uploaded_at  timestamptz NOT NULL,
  size_bytes   bigint,
  requested_at timestamptz NOT NULL DEFAULT now(),
  -- null: chosen for deletion, not confirmed yet.
  deleted_at   timestamptz,
  PRIMARY KEY (bucket, path)
);
CREATE INDEX IF NOT EXISTS file_deletions_open_idx ON public.file_deletions (kind, requested_at) WHERE deleted_at IS NULL;
ALTER TABLE public.file_deletions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.file_deletions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.file_deletions FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.file_deletions TO service_role;

-- Every file the rule covers, with the kind of record that points to it.
CREATE OR REPLACE FUNCTION public.file_retention_files(p_kind text)
RETURNS TABLE (bucket text, path text, source text, record_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT 'maintenance-photos', p.storage_path, 'maintenance_photo', p.id FROM public.maintenance_photos p WHERE p_kind = 'photo'
  UNION ALL SELECT 'worker-work-photos', w.path, 'task_photo', w.report_id FROM public.worker_work_photos w WHERE p_kind = 'photo'
  UNION ALL SELECT 'worker-work-photos', r.photo_path, 'task_photo', r.id FROM public.worker_work_reports r WHERE p_kind = 'photo' AND r.photo_path IS NOT NULL
  UNION ALL SELECT 'worker-work-photos', f.path, 'fault_photo', f.fault_id FROM public.vehicle_fault_photos f WHERE p_kind = 'photo'
  UNION ALL SELECT 'support-attachments', a.storage_path, 'support_image', a.id FROM public.support_ticket_attachments a WHERE p_kind = 'photo'
  UNION ALL SELECT 'communication-attachments', m.attachment_path, 'chat_image', m.id FROM public.messages m WHERE p_kind = 'photo' AND m.attachment_kind = 'image'
  UNION ALL SELECT 'worker-work-voice', r.voice_path, 'task_description', r.id FROM public.worker_work_reports r WHERE p_kind = 'voice' AND r.voice_path IS NOT NULL
  UNION ALL SELECT 'worker-work-voice', r.final_voice_path, 'task_notes', r.id FROM public.worker_work_reports r WHERE p_kind = 'voice' AND r.final_voice_path IS NOT NULL
  UNION ALL SELECT 'worker-work-voice', h.voice_path, 'pause_reason', h.id FROM public.work_task_holds h WHERE p_kind = 'voice' AND h.voice_path IS NOT NULL
  UNION ALL SELECT 'worker-work-voice', v.voice_path, 'fault_voice', v.id FROM public.vehicle_fault_reports v WHERE p_kind = 'voice' AND v.voice_path IS NOT NULL
  UNION ALL SELECT 'communication-attachments', m.attachment_path, 'chat_voice', m.id FROM public.messages m WHERE p_kind = 'voice' AND m.attachment_kind = 'voice';
$$;

-- How long a kind is kept. No setting: null, and nothing is ever due.
CREATE OR REPLACE FUNCTION public.file_retention_days(p_kind text)
RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.days FROM public.retention_settings s WHERE s.key = CASE p_kind WHEN 'photo' THEN 'uploaded_images' WHEN 'voice' THEN 'uploaded_voice' END;
$$;

-- Read only: the files that are due by p_until (now: the dry run), oldest first.
CREATE OR REPLACE FUNCTION public.file_retention_list(p_kind text, p_until timestamptz DEFAULT now(), p_limit integer DEFAULT 1000)
RETURNS TABLE (bucket text, path text, uploaded_at timestamptz, due_at timestamptz, size_bytes bigint, sources text[], records integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT o.bucket_id, o.name, o.created_at, o.created_at + make_interval(days => public.file_retention_days(p_kind)), (o.metadata ->> 'size')::bigint,
         array_agg(DISTINCT f.source), count(DISTINCT f.record_id)::integer
    FROM public.file_retention_files(p_kind) f JOIN storage.objects o ON o.bucket_id = f.bucket AND o.name = f.path
   WHERE o.created_at < p_until - make_interval(days => public.file_retention_days(p_kind))
   GROUP BY o.bucket_id, o.name, o.created_at, o.metadata
   ORDER BY o.created_at, o.bucket_id, o.name
   LIMIT greatest(1, least(p_limit, 100000));
$$;

-- The same as one line of figures, for the daily preview.
CREATE OR REPLACE FUNCTION public.file_retention_summary(p_kind text)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH kept AS (
    SELECT DISTINCT o.bucket_id, o.name, o.created_at, (o.metadata ->> 'size')::bigint AS size
      FROM public.file_retention_files(p_kind) f JOIN storage.objects o ON o.bucket_id = f.bucket AND o.name = f.path)
  SELECT jsonb_build_object('days', d.days, 'files', count(k.name), 'due', count(k.name) FILTER (WHERE k.created_at < now() - make_interval(days => d.days)),
           'due_bytes', coalesce(sum(k.size) FILTER (WHERE k.created_at < now() - make_interval(days => d.days)), 0),
           'due_in_7_days', count(k.name) FILTER (WHERE k.created_at < now() + interval '7 days' - make_interval(days => d.days)),
           'next_due_at', min(k.created_at) + make_interval(days => d.days))
    FROM (SELECT public.file_retention_days(p_kind) AS days) d LEFT JOIN kept k ON true GROUP BY d.days;
$$;

-- Chooses the next files to delete and writes them down before anything is deleted. Files chosen earlier and not
-- confirmed come first. Every returned file is due at this moment.
CREATE OR REPLACE FUNCTION public.file_retention_begin(p_kind text, p_limit integer DEFAULT 500)
RETURNS TABLE (bucket text, path text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_limit integer := greatest(1, least(coalesce(p_limit, 500), 1000));
  v_days integer := public.file_retention_days(p_kind);
BEGIN
  IF v_days IS NULL THEN RAISE EXCEPTION 'no retention period for %', p_kind USING ERRCODE = '22023'; END IF;
  -- Two runs at once would only repeat each other's work.
  PERFORM pg_advisory_xact_lock(hashtext('suc-file-retention'), hashtext(p_kind));
  INSERT INTO public.file_deletions AS d (bucket, path, kind, uploaded_at, size_bytes)
  SELECT l.bucket, l.path, p_kind, l.uploaded_at, l.size_bytes FROM public.file_retention_list(p_kind, now(), 100000) l
   WHERE NOT EXISTS (SELECT 1 FROM public.file_deletions x WHERE x.bucket = l.bucket AND x.path = l.path)
   LIMIT v_limit
  ON CONFLICT DO NOTHING;
  RETURN QUERY SELECT d.bucket, d.path FROM public.file_deletions d
   WHERE d.kind = p_kind AND d.deleted_at IS NULL AND d.uploaded_at < now() - make_interval(days => v_days)
   ORDER BY d.requested_at, d.uploaded_at, d.path LIMIT v_limit;
END;
$$;

-- Marks chosen files that are really gone from Storage; returns how many of p_paths are gone.
CREATE OR REPLACE FUNCTION public.file_retention_done(p_bucket text, p_paths text[])
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.file_deletions d SET deleted_at = now()
   WHERE d.bucket = p_bucket AND d.path = ANY (p_paths) AND d.deleted_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = d.bucket AND o.name = d.path);
  RETURN (SELECT count(*) FROM public.file_deletions d WHERE d.bucket = p_bucket AND d.path = ANY (p_paths) AND d.deleted_at IS NOT NULL);
END;
$$;

-- Run log of the app's daily jobs, read by the Developer's System health.
CREATE OR REPLACE FUNCTION public.record_app_job_run(p_job text, p_status text, p_started_at timestamptz, p_details jsonb, p_error text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_job NOT IN ('file_retention', 'account_erasure') OR p_status NOT IN ('succeeded', 'failed') THEN RAISE EXCEPTION 'invalid run' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.maintenance_job_runs (job, started_at, finished_at, status, details, error)
  VALUES (p_job, coalesce(p_started_at, now()), now(), p_status, coalesce(p_details, '{}'::jsonb), left(p_error, 2000));
END;
$$;

CREATE OR REPLACE FUNCTION public.image_retention_candidates(p_limit integer DEFAULT 500)
RETURNS TABLE (bucket text, path text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT NULL::text, NULL::text WHERE false;
$$;

DO $$
DECLARE f regprocedure;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.file_retention_files(text)', 'public.file_retention_days(text)', 'public.file_retention_list(text, timestamptz, integer)',
    'public.file_retention_summary(text)', 'public.file_retention_begin(text, integer)', 'public.file_retention_done(text, text[])',
    'public.record_app_job_run(text, text, timestamptz, jsonb, text)', 'public.image_retention_candidates(integer)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $$;

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261224220000', 'file_retention') ON CONFLICT DO NOTHING;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Rollback (deleted files do not come back; the list of deleted files is lost). image_retention_candidates() stays
-- empty on purpose: its old version, in 20261223140000_vehicle_fault_reports.sql, selects files by the wrong date.
--   BEGIN;
--   DROP FUNCTION public.record_app_job_run(text, text, timestamptz, jsonb, text);
--   DROP FUNCTION public.file_retention_done(text, text[]);
--   DROP FUNCTION public.file_retention_begin(text, integer);
--   DROP FUNCTION public.file_retention_summary(text);
--   DROP FUNCTION public.file_retention_list(text, timestamptz, integer);
--   DROP FUNCTION public.file_retention_days(text);
--   DROP FUNCTION public.file_retention_files(text);
--   DROP TABLE public.file_deletions;
--   DELETE FROM public.retention_settings WHERE key = 'uploaded_voice';
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261224220000';
--   COMMIT;
