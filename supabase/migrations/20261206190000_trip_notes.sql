-- Trip notes on the Admin trip detail page.
--
-- Requested by the user on 2026-12-06 (the detail page from the Admin
-- prototype has a "trip notes" panel). A note is written by an account with
-- `tracking:manage` (Admin/Developer) about one tracked person, and is linked
-- to that person's active trip when there is one.
--
-- Server-only like the other operational tables: RLS forced, no grants to
-- anon/authenticated; the app checks the permission and writes with the
-- service role. Notes are append-only (no UPDATE/DELETE for service_role).
--
-- Safe to re-run. Requires 20261205220000.
-- Rollback: DROP TABLE public.trip_notes;

BEGIN;

CREATE TABLE IF NOT EXISTS public.trip_notes (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_id  uuid        NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  trip_id     uuid        REFERENCES public.trips (id) ON DELETE SET NULL,
  author_id   uuid        NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  body        text        NOT NULL CHECK (body = btrim(body) AND char_length(body) BETWEEN 1 AND 1000),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS trip_notes_subject_idx ON public.trip_notes (subject_id, created_at DESC);

ALTER TABLE public.trip_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trip_notes FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.trip_notes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.trip_notes TO service_role;
REVOKE UPDATE, DELETE ON public.trip_notes FROM service_role;

COMMIT;
