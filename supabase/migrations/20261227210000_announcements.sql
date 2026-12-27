-- Announcements: an Admin sends a notification to chosen roles or to the whole system (user request 2026-12-27).
--
-- One row per person in `notifications`, as every stored notification, with its own category so the app shows its text
-- in full and with its own icon. Who sent it, to whom and to how many is in the audit log.
--
-- EFFECT ON EXISTING DATA: none. One CHECK constraint accepts one more value; the app version before this one keeps
-- working (it shows an announcement without an icon). Safe to re-run. Rollback: end of file.

BEGIN;

ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_category_check;
ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_category_check CHECK (category IN ('maintenance', 'workshop', 'parts', 'trips', 'approvals', 'tasks', 'finance', 'announcement'));

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261227210000', 'announcements') ON CONFLICT DO NOTHING;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Rollback (deletes the announcements already sent):
--   BEGIN;
--   DELETE FROM public.notifications WHERE category = 'announcement';
--   ALTER TABLE public.notifications DROP CONSTRAINT notifications_category_check;
--   ALTER TABLE public.notifications ADD CONSTRAINT notifications_category_check CHECK (category IN ('maintenance', 'workshop', 'parts', 'trips', 'approvals', 'tasks', 'finance'));
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261227210000';
--   COMMIT;
