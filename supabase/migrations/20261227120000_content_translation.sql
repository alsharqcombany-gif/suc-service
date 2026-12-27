-- Automatic translation of what people type (user request 2026-12-27): Arabic, English, Hindi, Urdu.
--
-- One translation memory for the whole system, keyed by the TEXT itself, not by the table it came from:
--   translation_sources  which columns hold text to translate (one call to translation_register() adds a column)
--   translation_texts    every distinct text once, exactly as typed, with its language
--   translations         its translation into each other language, and at the same time the work queue
--   translation_usage    characters sent to Google, per day (Pacific time, as Google counts them)
--   translation_settings the switches and limits (one row)
--
-- The business tables are not changed and never hold a translation. A trigger on each registered column copies a new or
-- edited text here in the same transaction; the server translates it afterwards. The trigger can never refuse or fail a
-- save. An edited text is another text, so it gets its own translation. A correction made by hand is never replaced.
--
-- Modes: 'auto' is translated into the other languages at once. 'on_view' (chat messages) is translated only into a
-- language somebody actually reads it in.
--
-- Access: the server key only. The app shows a translation only to someone who already has the original text.
--
-- EFFECT ON EXISTING DATA: none. Existing texts are added gradually by translation_backfill(), called by the daily job.
-- The app version before this one is not affected. Safe to re-run. Rollback: end of file.

BEGIN;

CREATE TABLE IF NOT EXISTS public.translation_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled boolean NOT NULL DEFAULT true,
  -- Google's free allowance is 500,000 characters a month; the margin covers its own counting.
  monthly_char_limit integer NOT NULL DEFAULT 450000 CHECK (monthly_char_limit BETWEEN 0 AND 1000000000),
  daily_char_limit integer NOT NULL DEFAULT 60000 CHECK (daily_char_limit BETWEEN 0 AND 1000000000),
  -- Older texts use at most this many characters a day, so new texts always have room.
  backfill_daily_chars integer NOT NULL DEFAULT 10000 CHECK (backfill_daily_chars BETWEEN 0 AND 1000000000),
  -- Set after a refused key or a used-up quota: nothing is sent before it.
  paused_until timestamptz,
  pause_reason text CHECK (char_length(pause_reason) <= 200),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
INSERT INTO public.translation_settings DEFAULT VALUES ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS public.translation_usage (
  day date PRIMARY KEY,
  characters bigint NOT NULL DEFAULT 0 CHECK (characters >= 0),
  backfill_characters bigint NOT NULL DEFAULT 0 CHECK (backfill_characters >= 0),
  translated integer NOT NULL DEFAULT 0,
  failures integer NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS public.translation_sources (
  table_name text NOT NULL,
  column_name text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('auto', 'on_view')),
  -- false: the Admin's review list never shows these texts (private messages, the Supervisors' inventory).
  reviewable boolean NOT NULL DEFAULT true,
  PRIMARY KEY (table_name, column_name)
);

CREATE TABLE IF NOT EXISTS public.translation_texts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  hash bytea NOT NULL UNIQUE CHECK (octet_length(hash) = 32),
  source text NOT NULL CHECK (char_length(source) BETWEEN 2 AND 5000),
  -- The language it was written in; null until Google says so. Any language code, not only the four.
  source_locale text CHECK (char_length(source_locale) BETWEEN 2 AND 20),
  mode text NOT NULL CHECK (mode IN ('auto', 'on_view')),
  reviewable boolean NOT NULL DEFAULT true,
  priority smallint NOT NULL DEFAULT 0 CHECK (priority BETWEEN -1 AND 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  checked_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS translation_texts_checked_idx ON public.translation_texts (checked_at);
CREATE INDEX IF NOT EXISTS translation_texts_review_idx ON public.translation_texts (id DESC) WHERE reviewable;

CREATE TABLE IF NOT EXISTS public.translations (
  text_id bigint NOT NULL REFERENCES public.translation_texts (id) ON DELETE CASCADE,
  locale text NOT NULL CHECK (locale IN ('ar', 'en', 'hi', 'ur')),
  text text CHECK (char_length(text) BETWEEN 1 AND 20000),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'failed')),
  origin text NOT NULL DEFAULT 'machine' CHECK (origin IN ('machine', 'manual')),
  attempts smallint NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  -- One worker at a time: the token of the one translating it now, until the lease ends.
  lease uuid,
  lease_until timestamptz,
  error text CHECK (char_length(error) <= 200),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  PRIMARY KEY (text_id, locale),
  CONSTRAINT translations_done CHECK ((status = 'done') = (text IS NOT NULL)),
  CONSTRAINT translations_manual CHECK (origin = 'machine' OR status = 'done')
);
CREATE INDEX IF NOT EXISTS translations_queue_idx ON public.translations (next_attempt_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS translations_lease_idx ON public.translations (lease) WHERE lease IS NOT NULL;
CREATE INDEX IF NOT EXISTS translations_failed_idx ON public.translations (updated_at) WHERE status = 'failed';

-- ── The text itself ─────────────────────────────────────────────────────────

-- Mirror of `normalizeContent` in src/features/translation/model.ts: the two must agree or nothing is found.
CREATE OR REPLACE FUNCTION public.translation_normalize(p_text text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$ SELECT btrim(p_text, E' \t\n\r') $$;

CREATE OR REPLACE FUNCTION public.translation_hash(p_text text) RETURNS bytea
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$ SELECT sha256(convert_to(public.translation_normalize(p_text), 'UTF8')) $$;

-- Mirror of `isTranslatable`: words, not numbers, codes, links, emails, plates or the app's own keys and figures.
CREATE OR REPLACE FUNCTION public.translation_wanted(p_text text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT p_text IS NOT NULL
     AND char_length(public.translation_normalize(p_text)) BETWEEN 2 AND 5000
     AND public.translation_normalize(p_text) !~ '^[a-z_]+(:[a-z_]+)+$'
     AND public.translation_normalize(p_text) !~ '^[a-z]+(_[a-z0-9]+)+$'
     AND public.translation_normalize(p_text) !~ '^[{\[].*[}\]]$'
     AND regexp_replace(p_text, '(https?://\S+|\S+@\S+|\S*[0-9٠-٩۰-۹]\S*)', ' ', 'g')
         ~ '[A-Za-z\u00C0-\u024F\u02B0-\u04FF\u0610-\u061A\u0620-\u065F\u066E-\u06D3\u06D5-\u06EF\u06FA-\u06FF\u0900-\u0963\u0971-\u0E4E\u3040-\u9FFF\uAC00-\uD7AF]{2,}'
$$;

-- Mirror of `guessLocale`: only what the letters prove. Latin letters prove nothing (English, or Urdu and Hindi in
-- Latin letters), so Google decides there.
CREATE OR REPLACE FUNCTION public.translation_guess(p_text text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE
    WHEN d > a AND d > l THEN 'hi'
    WHEN a > d AND a >= l THEN CASE
      WHEN p_text ~ '[ٹڈڑںھہۂۃےۓ]' THEN 'ur'
      WHEN p_text ~ '[پچژکگی]' THEN NULL
      ELSE 'ar' END
    ELSE NULL END
  FROM (SELECT char_length(regexp_replace(p_text, '[^ऀ-ॿ]', '', 'g')) AS d,
               char_length(regexp_replace(p_text, '[^ؠ-يٮ-ۓ]', '', 'g')) AS a,
               char_length(regexp_replace(p_text, '[^A-Za-zÀ-ɏ]', '', 'g')) AS l) AS n
$$;

-- ── Taking texts in ─────────────────────────────────────────────────────────

-- Remembers one text and queues its missing translations. Returns its id, or null when there is nothing to translate.
CREATE OR REPLACE FUNCTION public.translation_capture(p_text text, p_mode text DEFAULT 'auto', p_reviewable boolean DEFAULT true, p_priority smallint DEFAULT 0)
RETURNS bigint
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_id bigint; v_locale text;
BEGIN
  IF NOT public.translation_wanted(p_text) THEN RETURN NULL; END IF;
  INSERT INTO public.translation_texts AS t (hash, source, source_locale, mode, reviewable, priority)
  VALUES (public.translation_hash(p_text), public.translation_normalize(p_text), public.translation_guess(p_text), p_mode, p_reviewable, p_priority)
  ON CONFLICT (hash) DO UPDATE SET
    mode = CASE WHEN t.mode = 'auto' THEN 'auto' ELSE EXCLUDED.mode END,
    reviewable = t.reviewable OR EXCLUDED.reviewable,
    priority = greatest(t.priority, EXCLUDED.priority),
    checked_at = now()
    WHERE (t.mode <> 'auto' AND EXCLUDED.mode = 'auto') OR (EXCLUDED.reviewable AND NOT t.reviewable) OR EXCLUDED.priority > t.priority
       OR t.checked_at < now() - interval '1 day'
  RETURNING id, source_locale INTO v_id, v_locale;
  -- Known already and nothing to change.
  IF v_id IS NULL THEN RETURN (SELECT id FROM public.translation_texts WHERE hash = public.translation_hash(p_text)); END IF;
  IF p_mode = 'auto' THEN
    INSERT INTO public.translations (text_id, locale)
    SELECT v_id, l FROM unnest(ARRAY['ar', 'en', 'hi', 'ur']) AS l WHERE l IS DISTINCT FROM v_locale
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN v_id;
END;
$$;

-- The texts of one column value: the value itself; of a name kept per language ({"ar":…,"en":…}) only a value used for
-- more than one language, which means nobody translated it; of a list, its texts.
CREATE OR REPLACE FUNCTION public.translation_values(p_value jsonb) RETURNS SETOF text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT p_value #>> '{}' WHERE jsonb_typeof(p_value) = 'string'
  UNION ALL
  SELECT v FROM jsonb_each_text(CASE WHEN jsonb_typeof(p_value) = 'object' THEN p_value ELSE '{}'::jsonb END) AS e(k, v) GROUP BY v HAVING count(*) > 1
  UNION ALL
  SELECT DISTINCT v FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(p_value) = 'array' THEN p_value ELSE '[]'::jsonb END) AS v
$$;

CREATE OR REPLACE FUNCTION public.translation_capture_row() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_new jsonb := to_jsonb(NEW); v_old jsonb := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) ELSE '{}'::jsonb END; s record; v text;
BEGIN
  FOR s IN SELECT column_name, mode, reviewable FROM public.translation_sources WHERE table_name = TG_TABLE_NAME LOOP
    CONTINUE WHEN v_new -> s.column_name IS NOT DISTINCT FROM v_old -> s.column_name OR jsonb_typeof(v_new -> s.column_name) = 'null';
    FOR v IN SELECT public.translation_values(v_new -> s.column_name) LOOP
      PERFORM public.translation_capture(v, s.mode, s.reviewable, 0::smallint);
    END LOOP;
  END LOOP;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  -- Translation is never a condition for saving.
  RAISE WARNING 'translation: % not captured (%)', TG_TABLE_NAME, SQLSTATE;
  RETURN NULL;
END;
$$;

-- Adds columns to the system: this one line is all a new feature needs in its migration.
CREATE OR REPLACE FUNCTION public.translation_register(p_table text, p_columns text[], p_mode text DEFAULT 'auto', p_reviewable boolean DEFAULT true)
RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = '' AS $$
DECLARE v_columns text;
BEGIN
  INSERT INTO public.translation_sources (table_name, column_name, mode, reviewable)
  SELECT p_table, c, p_mode, p_reviewable FROM unnest(p_columns) AS c
  ON CONFLICT (table_name, column_name) DO UPDATE SET mode = EXCLUDED.mode, reviewable = EXCLUDED.reviewable;
  SELECT string_agg(format('%I', column_name), ', ') INTO v_columns FROM public.translation_sources WHERE table_name = p_table;
  EXECUTE format('DROP TRIGGER IF EXISTS translation_capture ON public.%I', p_table);
  EXECUTE format('CREATE TRIGGER translation_capture AFTER INSERT OR UPDATE OF %s ON public.%I FOR EACH ROW EXECUTE FUNCTION public.translation_capture_row()', v_columns, p_table);
END;
$$;

SELECT public.translation_register(t, c) FROM (VALUES
  ('branches', ARRAY['name']),
  ('maintenance_centers', ARRAY['name', 'address', 'notes']),
  ('vehicles', ARRAY['description']),
  ('vehicle_supervisor_assignments', ARRAY['reason']),
  ('maintenance_cards', ARRAY['title', 'description', 'hold_note', 'notes', 'inspection_result', 'inspection_notes']),
  ('maintenance_card_events', ARRAY['note']),
  ('maintenance_tasks', ARRAY['title']),
  ('maintenance_fault_types', ARRAY['names']),
  ('card_extension_requests', ARRAY['note', 'decision_note']),
  ('delays', ARRAY['reason', 'resolution_note']),
  ('delay_events', ARRAY['note']),
  ('trips', ARRAY['origin', 'destination', 'purpose_note']),
  ('trip_notes', ARRAY['body']),
  ('tracking_events', ARRAY['zone_name']),
  ('assigned_tasks', ARRAY['description', 'task_type_names']),
  ('worker_task_types', ARRAY['names']),
  ('worker_work_reports', ARRAY['title', 'notes', 'review_note', 'damage_notes', 'final_description', 'task_type_names']),
  ('work_task_holds', ARRAY['reason']),
  ('work_report_appeals', ARRAY['reason', 'decision_note']),
  ('work_report_evaluation_history', ARRAY['reason']),
  ('work_shifts', ARRAY['names']),
  ('vehicle_fault_categories', ARRAY['names']),
  ('vehicle_fault_reports', ARRAY['description', 'category_names']),
  ('branch_evaluations', ARRAY['name']),
  ('evaluation_ranking_changes', ARRAY['reason']),
  ('notifications', ARRAY['title', 'body']),
  ('support_tickets', ARRAY['subject', 'description']),
  ('support_ticket_messages', ARRAY['body']),
  ('supervisor_wallet_entries', ARRAY['description', 'reverse_reason']),
  ('vault_transactions', ARRAY['source', 'purpose']),
  ('account_status', ARRAY['reason']),
  ('account_status_events', ARRAY['reason'])
) AS s(t, c);
-- The Admin has no access to the Supervisors' inventory (user decision 2026-12-23), so not here either.
SELECT public.translation_register('inventory_items', ARRAY['name'], 'auto', false);
SELECT public.translation_register('inventory_movements', ARRAY['note'], 'auto', false);
-- Conversations: the original always stays in view; private, so never in the review list.
SELECT public.translation_register('messages', ARRAY['body'], 'on_view', false);
SELECT public.translation_register('conversations', ARRAY['subject'], 'auto', false);

-- ── Reading ─────────────────────────────────────────────────────────────────

-- The translations into one language of texts the caller has. A known text without one is queued now, so the answer
-- improves by itself. Unknown texts are not queued: nobody can spend the allowance on texts that are not in the system.
CREATE OR REPLACE FUNCTION public.translation_lookup(p_locale text, p_hashes text[])
RETURNS TABLE (hash text, text text, pending boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_locale NOT IN ('ar', 'en', 'hi', 'ur') OR cardinality(p_hashes) > 2000 THEN RAISE EXCEPTION 'invalid lookup' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.translations (text_id, locale)
  SELECT t.id, p_locale FROM public.translation_texts t
   WHERE t.hash IN (SELECT decode(h, 'hex') FROM unnest(p_hashes) AS h) AND t.source_locale IS DISTINCT FROM p_locale
     AND NOT EXISTS (SELECT 1 FROM public.translations r WHERE r.text_id = t.id AND r.locale = p_locale)
  ON CONFLICT DO NOTHING;
  -- Somebody is looking at it now: it goes first, also when it is an older text.
  UPDATE public.translation_texts t SET priority = 1
   WHERE t.hash IN (SELECT decode(h, 'hex') FROM unnest(p_hashes) AS h) AND t.priority < 1
     AND EXISTS (SELECT 1 FROM public.translations r WHERE r.text_id = t.id AND r.locale = p_locale AND r.status = 'pending');
  RETURN QUERY
  SELECT encode(t.hash, 'hex'), r.text, r.status = 'pending'
    FROM public.translation_texts t JOIN public.translations r ON r.text_id = t.id AND r.locale = p_locale
   WHERE t.hash IN (SELECT decode(h, 'hex') FROM unnest(p_hashes) AS h) AND r.status <> 'failed';
END;
$$;

-- The originals whose translation matches a search text, so a record is also found by its translated name.
CREATE OR REPLACE FUNCTION public.translation_search(p_locale text, p_pattern text, p_limit integer DEFAULT 50)
RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT t.source FROM public.translations r JOIN public.translation_texts t ON t.id = r.text_id
   WHERE r.locale = p_locale AND r.status = 'done' AND t.mode = 'auto' AND r.text ILIKE p_pattern AND char_length(t.source) <= 200
   ORDER BY char_length(t.source), t.id LIMIT least(p_limit, 100)
$$;

-- ── The queue ───────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.translation_today() RETURNS date
LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT (now() AT TIME ZONE 'America/Los_Angeles')::date $$;

-- Hands out work and books its characters first, under one lock: parallel workers together stay within the limits.
-- A text whose language is unknown is given for one language only; the answer names its language.
CREATE OR REPLACE FUNCTION public.translation_claim(p_lease uuid, p_max_items integer DEFAULT 100, p_max_chars integer DEFAULT 5000)
RETURNS TABLE (text_id bigint, locale text, source text, source_locale text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_set public.translation_settings; v_room bigint; v_old bigint; v_day date := public.translation_today(); v_chars bigint := 0; v_old_used bigint := 0; r record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.translations q WHERE q.status = 'pending' AND q.next_attempt_at <= now()) THEN RETURN; END IF;
  SELECT * INTO v_set FROM public.translation_settings FOR UPDATE;
  IF NOT v_set.enabled OR v_set.paused_until > now() THEN RETURN; END IF;
  SELECT least(v_set.monthly_char_limit - coalesce(sum(u.characters) FILTER (WHERE u.day >= date_trunc('month', v_day)::date), 0),
               v_set.daily_char_limit - coalesce(sum(u.characters) FILTER (WHERE u.day = v_day), 0), p_max_chars),
         v_set.backfill_daily_chars - coalesce(sum(u.backfill_characters) FILTER (WHERE u.day = v_day), 0)
    INTO v_room, v_old FROM public.translation_usage u WHERE u.day >= date_trunc('month', v_day)::date;
  FOR r IN
    SELECT q.text_id, q.locale, t.source, t.source_locale, t.priority, char_length(t.source) AS n
      FROM public.translations q JOIN public.translation_texts t ON t.id = q.text_id
     WHERE q.status = 'pending' AND q.next_attempt_at <= now() AND (q.lease_until IS NULL OR q.lease_until < now())
       AND (t.source_locale IS NOT NULL OR (
             -- One language at a time until its own language is known, and not the likeliest one.
             q.locale = (SELECT p.locale FROM public.translations p WHERE p.text_id = q.text_id AND p.status = 'pending'
                          ORDER BY array_position(ARRAY['ar', 'hi', 'ur', 'en'], p.locale) LIMIT 1)))
     ORDER BY t.priority DESC, q.next_attempt_at, q.text_id
     LIMIT p_max_items
     FOR UPDATE OF q SKIP LOCKED
  LOOP
    CONTINUE WHEN v_chars + r.n > v_room OR (r.priority < 0 AND v_old_used + r.n > v_old);
    v_chars := v_chars + r.n;
    IF r.priority < 0 THEN v_old_used := v_old_used + r.n; END IF;
    UPDATE public.translations q SET lease = p_lease, lease_until = now() + interval '2 minutes' WHERE q.text_id = r.text_id AND q.locale = r.locale;
    text_id := r.text_id; locale := r.locale; source := r.source; source_locale := r.source_locale;
    RETURN NEXT;
  END LOOP;
  IF v_chars > 0 THEN
    INSERT INTO public.translation_usage AS u (day, characters, backfill_characters) VALUES (v_day, v_chars, v_old_used)
    ON CONFLICT (day) DO UPDATE SET characters = u.characters + EXCLUDED.characters, backfill_characters = u.backfill_characters + EXCLUDED.backfill_characters;
  END IF;
END;
$$;

-- Saves answers: [{"id":1,"locale":"en","text":"…","detected":"ar"}]. Only rows this worker still holds, and never a
-- correction made by hand in the meantime.
CREATE OR REPLACE FUNCTION public.translation_finish(p_lease uuid, p_items jsonb) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_done integer;
BEGIN
  UPDATE public.translation_texts t SET source_locale = i.detected
    FROM (SELECT DISTINCT ON ((e ->> 'id')) (e ->> 'id')::bigint AS id, e ->> 'detected' AS detected FROM jsonb_array_elements(p_items) e WHERE e ->> 'detected' IS NOT NULL) i
   WHERE t.id = i.id AND t.source_locale IS NULL;
  UPDATE public.translations q SET text = i.text, status = 'done', lease = NULL, lease_until = NULL, error = NULL, updated_at = now()
    FROM (SELECT (e ->> 'id')::bigint AS id, e ->> 'locale' AS locale, left(e ->> 'text', 20000) AS text FROM jsonb_array_elements(p_items) e WHERE btrim(e ->> 'text') <> '') i
   WHERE q.text_id = i.id AND q.locale = i.locale AND q.lease = p_lease AND q.origin = 'machine';
  GET DIAGNOSTICS v_done = ROW_COUNT;
  -- Its own language needs no translation.
  DELETE FROM public.translations q USING public.translation_texts t
   WHERE q.text_id = t.id AND q.locale = t.source_locale AND q.origin = 'machine' AND t.id IN (SELECT (e ->> 'id')::bigint FROM jsonb_array_elements(p_items) e);
  UPDATE public.translation_usage SET translated = translated + v_done WHERE day = public.translation_today();
  RETURN v_done;
END;
$$;

-- Gives work back after a failure. Its characters are returned when Google did not translate them (p_refund).
-- p_pause_seconds > 0: the service itself is unavailable, so nothing is sent until then and the texts lose no attempt.
CREATE OR REPLACE FUNCTION public.translation_fail(p_lease uuid, p_error text, p_permanent boolean DEFAULT false, p_refund boolean DEFAULT true, p_pause_seconds integer DEFAULT 0)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_chars bigint; v_old bigint;
BEGIN
  SELECT coalesce(sum(char_length(t.source)), 0), coalesce(sum(char_length(t.source)) FILTER (WHERE t.priority < 0), 0) INTO v_chars, v_old
    FROM public.translations q JOIN public.translation_texts t ON t.id = q.text_id WHERE q.lease = p_lease;
  UPDATE public.translations q SET
    attempts = q.attempts + CASE WHEN p_pause_seconds > 0 THEN 0 ELSE 1 END,
    status = CASE WHEN p_pause_seconds <= 0 AND (p_permanent OR q.attempts + 1 >= 8) THEN 'failed' ELSE 'pending' END,
    -- 30 s, 1 min, 2 min … at most 6 hours.
    next_attempt_at = CASE WHEN p_pause_seconds > 0 THEN now() ELSE now() + least(interval '30 seconds' * power(2, q.attempts), interval '6 hours') END,
    lease = NULL, lease_until = NULL, error = left(p_error, 200), updated_at = now()
   WHERE q.lease = p_lease;
  IF p_pause_seconds > 0 THEN
    UPDATE public.translation_settings SET paused_until = now() + make_interval(secs => p_pause_seconds), pause_reason = left(p_error, 200) WHERE singleton;
  END IF;
  INSERT INTO public.translation_usage AS u (day, failures) VALUES (public.translation_today(), 1)
  ON CONFLICT (day) DO UPDATE SET failures = u.failures + 1,
    characters = greatest(0, u.characters - CASE WHEN p_refund THEN v_chars ELSE 0 END),
    backfill_characters = greatest(0, u.backfill_characters - CASE WHEN p_refund THEN v_old ELSE 0 END);
END;
$$;

-- ── Care ────────────────────────────────────────────────────────────────────

-- Adds texts saved before this system (or while the trigger was off), a few at a time, behind every new text.
CREATE OR REPLACE FUNCTION public.translation_backfill(p_limit integer DEFAULT 500) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record; v text; v_total integer := 0;
BEGIN
  FOR s IN SELECT * FROM public.translation_sources ORDER BY mode, table_name, column_name LOOP
    EXIT WHEN v_total >= p_limit;
    FOR v IN EXECUTE format(
      'SELECT DISTINCT public.translation_normalize(v) FROM public.%I x CROSS JOIN LATERAL public.translation_values(to_jsonb(x.%I)) AS v
        WHERE x.%I IS NOT NULL AND public.translation_wanted(v) AND NOT EXISTS (SELECT 1 FROM public.translation_texts t WHERE t.hash = public.translation_hash(v)) LIMIT %s',
      s.table_name, s.column_name, s.column_name, p_limit - v_total) LOOP
      PERFORM public.translation_capture(v, s.mode, s.reviewable, (-1)::smallint);
      v_total := v_total + 1;
    END LOOP;
  END LOOP;
  RETURN v_total;
END;
$$;

-- Forgets texts that are in no record any more (deleted or edited away): messages after a day, others after 30.
CREATE OR REPLACE FUNCTION public.translation_purge(p_limit integer DEFAULT 2000) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record; v_ids bigint[]; v_hashes bytea[]; v_found bytea[] := '{}'; v_part bytea[]; v_deleted integer;
BEGIN
  SELECT array_agg(id), array_agg(hash) INTO v_ids, v_hashes FROM (
    SELECT id, hash FROM public.translation_texts
     WHERE checked_at < now() - CASE WHEN mode = 'on_view' THEN interval '1 day' ELSE interval '30 days' END
     ORDER BY checked_at LIMIT p_limit) AS c;
  IF v_ids IS NULL THEN RETURN 0; END IF;
  FOR s IN SELECT * FROM public.translation_sources LOOP
    EXECUTE format('SELECT array_agg(DISTINCT public.translation_hash(v)) FROM public.%I x CROSS JOIN LATERAL public.translation_values(to_jsonb(x.%I)) AS v
                     WHERE x.%I IS NOT NULL AND public.translation_hash(v) = ANY ($1)', s.table_name, s.column_name, s.column_name)
      INTO v_part USING v_hashes;
    v_found := v_found || coalesce(v_part, '{}');
  END LOOP;
  UPDATE public.translation_texts SET checked_at = now() WHERE id = ANY (v_ids) AND hash = ANY (v_found);
  DELETE FROM public.translation_texts WHERE id = ANY (v_ids) AND hash <> ALL (v_found);
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

-- ── The Admin's review and limits ───────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.translation_review(p_query text DEFAULT NULL, p_filter text DEFAULT 'all', p_before bigint DEFAULT NULL, p_limit integer DEFAULT 20)
RETURNS TABLE (id bigint, source text, source_locale text, created_at timestamptz, items jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT t.id, t.source, t.source_locale, t.created_at,
         (SELECT coalesce(jsonb_object_agg(r.locale, jsonb_build_object('text', r.text, 'status', r.status, 'origin', r.origin)), '{}'::jsonb) FROM public.translations r WHERE r.text_id = t.id)
    FROM public.translation_texts t
   WHERE t.reviewable AND (p_before IS NULL OR t.id < p_before)
     AND (p_query IS NULL OR t.source ILIKE p_query OR EXISTS (SELECT 1 FROM public.translations r WHERE r.text_id = t.id AND r.text ILIKE p_query))
     AND (p_filter = 'all' OR EXISTS (SELECT 1 FROM public.translations r WHERE r.text_id = t.id AND (
           (p_filter = 'manual' AND r.origin = 'manual') OR (p_filter = 'failed' AND r.status = 'failed') OR (p_filter = 'pending' AND r.status = 'pending'))))
   ORDER BY t.id DESC LIMIT least(p_limit, 100)
$$;

-- p_text null: drops the correction and asks for an automatic translation again.
CREATE OR REPLACE FUNCTION public.translation_correct(p_id bigint, p_locale text, p_text text, p_actor uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.translation_texts WHERE id = p_id AND reviewable) THEN RETURN false; END IF;
  IF p_text IS NULL THEN
    -- The original's own language has no automatic translation to return to.
    DELETE FROM public.translations r USING public.translation_texts t WHERE r.text_id = p_id AND r.locale = p_locale AND t.id = p_id AND t.source_locale = p_locale;
    UPDATE public.translations SET text = NULL, status = 'pending', origin = 'machine', attempts = 0, next_attempt_at = now(), lease = NULL, lease_until = NULL, error = NULL, updated_at = now(), updated_by = p_actor
     WHERE text_id = p_id AND locale = p_locale;
  ELSE
    INSERT INTO public.translations (text_id, locale, text, status, origin, updated_by) VALUES (p_id, p_locale, btrim(p_text), 'done', 'manual', p_actor)
    ON CONFLICT (text_id, locale) DO UPDATE SET text = EXCLUDED.text, status = 'done', origin = 'manual', lease = NULL, lease_until = NULL, error = NULL, updated_at = now(), updated_by = p_actor;
  END IF;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.translation_status() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'enabled', s.enabled, 'monthlyLimit', s.monthly_char_limit, 'dailyLimit', s.daily_char_limit, 'backfillDaily', s.backfill_daily_chars,
    'pausedUntil', CASE WHEN s.paused_until > now() THEN s.paused_until END, 'pauseReason', CASE WHEN s.paused_until > now() THEN s.pause_reason END,
    'monthUsed', (SELECT coalesce(sum(characters), 0) FROM public.translation_usage WHERE day >= date_trunc('month', public.translation_today())::date),
    'dayUsed', (SELECT coalesce(sum(characters), 0) FROM public.translation_usage WHERE day = public.translation_today()),
    'pending', (SELECT count(*) FROM public.translations WHERE status = 'pending'),
    'failed', (SELECT count(*) FROM public.translations WHERE status = 'failed'),
    'manual', (SELECT count(*) FROM public.translations WHERE origin = 'manual'),
    'done', (SELECT count(*) FROM public.translations WHERE status = 'done'))
    FROM public.translation_settings s
$$;

CREATE OR REPLACE FUNCTION public.translation_configure(p_enabled boolean, p_monthly integer, p_daily integer, p_actor uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.translation_settings SET enabled = p_enabled, monthly_char_limit = p_monthly, daily_char_limit = p_daily, updated_at = now(), updated_by = p_actor
   WHERE singleton
$$;

-- "Try again": the failed ones start over, and a pause ends.
CREATE OR REPLACE FUNCTION public.translation_retry() RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v integer;
BEGIN
  UPDATE public.translation_settings SET paused_until = NULL, pause_reason = NULL WHERE singleton;
  UPDATE public.translations SET status = 'pending', attempts = 0, next_attempt_at = now(), error = NULL WHERE status = 'failed' OR (status = 'pending' AND next_attempt_at > now());
  GET DIAGNOSTICS v = ROW_COUNT;
  RETURN v;
END;
$$;

CREATE OR REPLACE FUNCTION public.record_app_job_run(p_job text, p_status text, p_started_at timestamptz, p_details jsonb, p_error text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_job NOT IN ('file_retention', 'account_erasure', 'translations') OR p_status NOT IN ('succeeded', 'failed') THEN RAISE EXCEPTION 'invalid run' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.maintenance_job_runs (job, started_at, finished_at, status, details, error)
  VALUES (p_job, coalesce(p_started_at, now()), now(), p_status, coalesce(p_details, '{}'::jsonb), left(p_error, 2000));
END;
$$;

-- ── Access: the server key only ─────────────────────────────────────────────

DO $$
DECLARE t text; f regprocedure;
BEGIN
  FOREACH t IN ARRAY ARRAY['translation_settings', 'translation_usage', 'translation_sources', 'translation_texts', 'translations'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated, service_role', t);
  END LOOP;
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'translation\_%' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['public.translation_capture(text, text, boolean, smallint)', 'public.translation_lookup(text, text[])', 'public.translation_search(text, text, integer)',
    'public.translation_claim(uuid, integer, integer)', 'public.translation_finish(uuid, jsonb)', 'public.translation_fail(uuid, text, boolean, boolean, integer)',
    'public.translation_backfill(integer)', 'public.translation_purge(integer)', 'public.translation_review(text, text, bigint, integer)',
    'public.translation_correct(bigint, text, text, uuid)', 'public.translation_status()', 'public.translation_configure(boolean, integer, integer, uuid)', 'public.translation_retry()']::regprocedure[] LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $$;

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261227120000', 'content_translation') ON CONFLICT DO NOTHING;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Rollback (all translations and corrections are lost; no business record is touched):
--   BEGIN;
--   DO $$ DECLARE t text; BEGIN FOR t IN SELECT DISTINCT table_name FROM public.translation_sources LOOP EXECUTE format('DROP TRIGGER IF EXISTS translation_capture ON public.%I', t); END LOOP; END $$;
--   DO $$ DECLARE f regprocedure; BEGIN FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'translation\_%' LOOP EXECUTE format('DROP FUNCTION %s', f); END LOOP; END $$;
--   DROP TABLE public.translations, public.translation_texts, public.translation_sources, public.translation_usage, public.translation_settings;
--   -- record_app_job_run: run its definition again from 20261224220000_file_retention.sql.
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261227120000';
--   NOTIFY pgrst, 'reload schema';
--   COMMIT;
