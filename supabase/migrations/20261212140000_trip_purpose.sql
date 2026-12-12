-- Trip reason (سبب الرحلة) for Driver trips.
--
-- Requested by the user on 2026-12-12. User decisions:
--   * A Driver must choose the reason when starting a trip, from a fixed list,
--     or "other" with a written reason; also for trips started from an
--     assigned task.
--   * Drivers only: Worker and Maintenance Supervisor trips are unchanged.
--   Reasons: vehicle delivery to a client, vehicle pick-up from a client,
--   transfer between branches, to a workshop, back from a workshop,
--   refueling or car wash, administrative errand, other.
--
-- Contents: trips.purpose and trips.purpose_note (both nullable: existing
-- trips and non-Driver trips have none). The app requires a reason for Driver
-- trips; the database guarantees the value is one of the list and that
-- "other" carries a written reason (and only "other" does).
--
-- No backfill, no change to existing rows. Apply BEFORE deploying the app
-- version that writes the columns (until then Driver trip starts fail).
-- Safe to re-run. Rollback: end of file.

BEGIN;

ALTER TABLE public.trips
  ADD COLUMN IF NOT EXISTS purpose      text,
  ADD COLUMN IF NOT EXISTS purpose_note text;

ALTER TABLE public.trips DROP CONSTRAINT IF EXISTS trips_purpose_check;
ALTER TABLE public.trips
  -- A CASE (not OR) so a NULL purpose can never make the check NULL, which would let it pass.
  ADD CONSTRAINT trips_purpose_check CHECK (
    CASE
      WHEN purpose IS NULL THEN purpose_note IS NULL
      WHEN purpose = 'other' THEN purpose_note IS NOT NULL AND char_length(purpose_note) BETWEEN 2 AND 200 AND purpose_note = btrim(purpose_note)
      ELSE purpose IN ('client_delivery', 'client_pickup', 'branch_transfer', 'to_workshop', 'from_workshop', 'fuel_wash', 'errand') AND purpose_note IS NULL
    END
  );

COMMIT;

-- Rollback (trip reasons are lost):
--   BEGIN;
--   ALTER TABLE public.trips DROP CONSTRAINT IF EXISTS trips_purpose_check,
--     DROP COLUMN IF EXISTS purpose_note, DROP COLUMN IF EXISTS purpose;
--   COMMIT;
