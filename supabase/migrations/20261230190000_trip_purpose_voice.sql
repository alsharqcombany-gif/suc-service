-- The written reason of a Driver trip ("other") may be recorded instead (user request 2026-12-30).
--
-- Contents:
--   1. trips.purpose_voice_path, purpose_voice_content_type, purpose_voice_size_bytes (all or none)
--   2. trips_purpose_check: "other" needs a written reason or a recording; no other reason has either
--   3. file_retention_files(): these recordings are deleted 90 days after upload like every other one
--
-- The file is in the private bucket worker-work-voice; only the server reads and writes it (`trips:own`).
-- EFFECT ON EXISTING DATA: none; the new columns are NULL. Apply BEFORE deploying the app version that reads them.
-- Safe to re-run. Rollback: end of file.

BEGIN;

ALTER TABLE public.trips
  ADD COLUMN IF NOT EXISTS purpose_voice_path         text,
  ADD COLUMN IF NOT EXISTS purpose_voice_content_type text,
  ADD COLUMN IF NOT EXISTS purpose_voice_size_bytes   integer;

ALTER TABLE public.trips DROP CONSTRAINT IF EXISTS trips_purpose_voice;
ALTER TABLE public.trips ADD CONSTRAINT trips_purpose_voice CHECK (
  num_nonnulls(purpose_voice_path, purpose_voice_content_type, purpose_voice_size_bytes) IN (0, 3)
  AND (purpose_voice_size_bytes IS NULL OR purpose_voice_size_bytes BETWEEN 1 AND 5242880));

ALTER TABLE public.trips DROP CONSTRAINT IF EXISTS trips_purpose_check;
ALTER TABLE public.trips
  -- A CASE (not OR) so a NULL purpose can never make the check NULL, which would let it pass.
  ADD CONSTRAINT trips_purpose_check CHECK (
    CASE
      WHEN purpose IS NULL THEN purpose_note IS NULL AND purpose_voice_path IS NULL
      WHEN purpose = 'other' THEN num_nonnulls(purpose_note, purpose_voice_path) > 0
        AND (purpose_note IS NULL OR (char_length(purpose_note) BETWEEN 2 AND 200 AND purpose_note = btrim(purpose_note)))
      ELSE purpose IN ('client_delivery', 'client_pickup', 'branch_transfer', 'to_workshop', 'from_workshop', 'fuel_wash', 'errand')
        AND purpose_note IS NULL AND purpose_voice_path IS NULL
    END
  );
CREATE UNIQUE INDEX IF NOT EXISTS trips_purpose_voice_path_key ON public.trips (purpose_voice_path) WHERE purpose_voice_path IS NOT NULL;

-- As in 20261224220000, with the last line added.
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
  UNION ALL SELECT 'communication-attachments', m.attachment_path, 'chat_voice', m.id FROM public.messages m WHERE p_kind = 'voice' AND m.attachment_kind = 'voice'
  UNION ALL SELECT 'worker-work-voice', t.purpose_voice_path, 'trip_reason', t.id FROM public.trips t WHERE p_kind = 'voice' AND t.purpose_voice_path IS NOT NULL;
$$;

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261230190000', 'trip_purpose_voice') ON CONFLICT DO NOTHING;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Rollback (recorded reasons are lost; those trips get a fixed written reason):
--   BEGIN;
--   Run CREATE OR REPLACE FUNCTION public.file_retention_files from 20261224220000_file_retention.sql.
--   ALTER TABLE public.trips DROP CONSTRAINT trips_purpose_check, DROP CONSTRAINT trips_purpose_voice;
--   UPDATE public.trips SET purpose_note = 'تسجيل صوتي' WHERE purpose = 'other' AND purpose_note IS NULL;
--   ALTER TABLE public.trips DROP COLUMN purpose_voice_path, DROP COLUMN purpose_voice_content_type, DROP COLUMN purpose_voice_size_bytes;
--   Add trips_purpose_check again from 20261212140000_trip_purpose.sql.
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261230190000';
--   COMMIT;
