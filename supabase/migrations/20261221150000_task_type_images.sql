-- Task types: an image uploaded by the Admin, shown beside the type.
--
-- Requested by the user on 2026-12-21: an icon next to every task type, whose
-- picture the Admin uploads. A type without one keeps the app's built-in icon.
--
-- Contents:
--   1. worker_task_types.image_path: the file in the bucket, NULL = no image.
--   2. Private bucket `task-type-images` (JPEG, up to 512 KB; the app sends
--      256 px images). No storage policies: only the server (service role)
--      uploads, after authorizing `evaluations:manage` and checking the bytes,
--      and signs URLs for reading. Not part of the 90-day image retention:
--      these are settings, not work photos.
--
-- Additive. The app version that uses it works without it (built-in icons,
-- uploads refused), and the version before ignores it. Safe to re-run.
-- Requires 20261209140000. Rollback (empty the bucket first):
--   BEGIN;
--   ALTER TABLE public.worker_task_types DROP COLUMN IF EXISTS image_path;
--   DELETE FROM storage.buckets WHERE id = 'task-type-images';
--   COMMIT;

BEGIN;

ALTER TABLE public.worker_task_types ADD COLUMN IF NOT EXISTS image_path text;
ALTER TABLE public.worker_task_types DROP CONSTRAINT IF EXISTS worker_task_types_image_path;
ALTER TABLE public.worker_task_types
  ADD CONSTRAINT worker_task_types_image_path CHECK (
    image_path IS NULL
    OR image_path ~ '^[a-z0-9_]{1,60}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$'
  );

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('task-type-images', 'task-type-images', false, 524288, ARRAY['image/jpeg'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;

COMMIT;

NOTIFY pgrst, 'reload schema';
