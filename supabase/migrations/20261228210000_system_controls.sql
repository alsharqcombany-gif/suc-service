-- The Developer's switches (user request 2026-12-28: "more control: close, open and enable things").
--
-- 1. public.system_controls: one row per switch the Developer has used. No row: the app's own default (the server's
--    environment for the services that had a variable; open for the rest), so nothing changes until a switch is used.
-- 2. set_system_control(): checks the key and its value. The app writes the audit log.
-- 3. While `messages` is false, only the Admin and the Developer can send chat messages. Checked here, so it holds for
--    every way a message can be sent. Technical support has its own tables and is not affected.
--
-- Additive only: no existing table or data is changed.

BEGIN;

CREATE TABLE public.system_controls (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- On/off switches, and offline work: 'on', 'drain' (ends without losing what devices hold) or the roles it is on for.
  CONSTRAINT system_controls_known CHECK (
    (key IN ('maintenance', 'registration', 'messages', 'translation', 'photo_deletion', 'voice_deletion', 'account_erasure') AND jsonb_typeof(value) = 'boolean')
    OR (key = 'offline' AND jsonb_typeof(value) = 'string' AND value #>> '{}' ~ '^(on|drain|[a-z]+(,[a-z]+)*)$' AND char_length(value #>> '{}') <= 200)
  )
);
ALTER TABLE public.system_controls ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.system_controls FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.system_controls FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.system_controls TO service_role;

CREATE FUNCTION public.set_system_control(p_key text, p_value jsonb)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  INSERT INTO public.system_controls (key, value) VALUES (p_key, p_value)
  ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now();
$$;
REVOKE ALL ON FUNCTION public.set_system_control(text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_system_control(text, jsonb) TO service_role;

CREATE FUNCTION public.messages_open()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.system_controls c WHERE c.key = 'messages' AND c.value = 'false'::jsonb)
     AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = NEW.sender_id AND u.raw_app_meta_data ->> 'role' IN ('admin', 'developer')) THEN
    RAISE EXCEPTION 'messages are closed' USING ERRCODE = 'SUC01';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.messages_open() FROM PUBLIC, anon, authenticated;
-- A group's own lines ("joined", "renamed") are not messages.
CREATE TRIGGER messages_open BEFORE INSERT ON public.messages
  FOR EACH ROW WHEN (NEW.event IS NULL) EXECUTE FUNCTION public.messages_open();

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261228210000', 'system_controls') ON CONFLICT DO NOTHING;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Rollback (every switch returns to the app's default):
--   BEGIN;
--   DROP TRIGGER messages_open ON public.messages;
--   DROP FUNCTION public.messages_open();
--   DROP FUNCTION public.set_system_control(text, jsonb);
--   DROP TABLE public.system_controls;
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261228210000';
--   COMMIT;
