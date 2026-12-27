-- Offline work: the ledger of operations recorded on a device and sent when the connection returned (2026-12-27).
--
-- Every operation carries an id made on the device. The first request that brings it claims the row; the answer is
-- stored with it. The same operation sent again (the answer was lost, the page was closed, two tabs were open) gets
-- the stored answer and changes nothing: no task, trip, photo or expense is ever created twice.
--
-- What each column is for:
--   id            the operation's id, made on the device (the idempotency key)
--   user_id       who recorded it; the id of one account is refused to any other
--   kind          what it does (`work.start`, `trip.end`, …), one of the kinds the app version knows
--   entity_id     the record it created or changed
--   role, branch_id   the account's role and branch when it was recorded, as the device said (history only; every rule
--                 is checked against the account as it is when the operation arrives)
--   payload_hash  the same id with other content is refused
--   captured_at   when the person did it, corrected for the device clock; received_at when it first arrived
--   status        processing → applied | rejected | conflict; only `applied` is final
--   claimed_at    a claim older than two minutes was interrupted and may be taken over
--
-- Access model unchanged: RLS forced, no policies, service_role only; the app authorizes every operation again.
-- Rows are removed 120 days after they arrived (a device keeps an unsent operation for as long as it takes, but one
-- recorded more than 30 days ago is not applied without the person confirming it).
--
-- EFFECT ON EXISTING DATA: none. One new table, one function and one daily job. The app works without it (offline
-- work then stays switched off). Safe to re-run. Rollback: end of file.

BEGIN;

CREATE TABLE IF NOT EXISTS public.offline_operations (
  id            uuid        PRIMARY KEY,
  user_id       uuid        NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  kind          text        NOT NULL,
  entity_id     uuid,
  role          text,
  branch_id     uuid,
  payload_hash  text        NOT NULL,
  captured_at   timestamptz NOT NULL,
  received_at   timestamptz NOT NULL DEFAULT now(),
  claimed_at    timestamptz NOT NULL DEFAULT now(),
  completed_at  timestamptz,
  status        text        NOT NULL DEFAULT 'processing',
  attempts      integer     NOT NULL DEFAULT 1,
  result        jsonb,
  error         text,
  CONSTRAINT offline_operations_kind_check CHECK (kind ~ '^[a-z]+\.[A-Za-z]+$' AND length(kind) <= 40),
  CONSTRAINT offline_operations_status_check CHECK (status IN ('processing', 'applied', 'rejected', 'conflict')),
  CONSTRAINT offline_operations_attempts_check CHECK (attempts > 0),
  CONSTRAINT offline_operations_completed_check CHECK ((status = 'applied') = (completed_at IS NOT NULL))
);

-- Which record an operation belongs to ("recorded without a connection", shown to the reviewer), and the account's own.
CREATE INDEX IF NOT EXISTS offline_operations_entity_idx ON public.offline_operations (entity_id) WHERE entity_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS offline_operations_user_idx ON public.offline_operations (user_id);
CREATE INDEX IF NOT EXISTS offline_operations_received_idx ON public.offline_operations (received_at);

ALTER TABLE public.offline_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.offline_operations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.offline_operations FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.offline_operations TO service_role;

CREATE OR REPLACE FUNCTION public.purge_offline_operations()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_count integer;
BEGIN
  DELETE FROM public.offline_operations WHERE received_at < now() - interval '120 days';
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$function$;
REVOKE ALL ON FUNCTION public.purge_offline_operations() FROM PUBLIC, anon, authenticated;

SELECT cron.schedule('suc-offline-operations-retention', '25 3 * * *', 'SELECT public.purge_offline_operations();');

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261227230000', 'offline_operations') ON CONFLICT DO NOTHING;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Rollback (operations already applied stay as they are; a device that sends one again could then repeat it, so
-- switch offline work off first):
--   BEGIN;
--   SELECT cron.unschedule('suc-offline-operations-retention');
--   DROP FUNCTION public.purge_offline_operations();
--   DROP TABLE public.offline_operations;
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261227230000';
--   COMMIT;
