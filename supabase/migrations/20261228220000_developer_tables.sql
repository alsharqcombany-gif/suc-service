-- The Developer's "Data tables" page (user request 2026-12-28): every table of the system and the rows in it.
--
-- 1. developer_tables(): every table of the public schema, how many rows it holds and its size.
-- 2. developer_table_page(): the columns of one table and a page of its rows, searched and sorted, or the one row with
--    a given key. A row a column points to also gives its name (the branch's name beside the branch's id).
--
-- Reading only: nothing here changes a row. The table and column names are taken from the catalogue, never from the
-- request. Two kinds of value never leave the database, and cannot be searched, sorted or matched either:
--   secret:  a column whose name says password, secret, token or hash, in any table, also one added later;
--   private: the text of chats and of personal notes, and the copies of chat text kept for translation.
-- The app only learns whether such a value is there.
--
-- Additive only: no existing table or data is changed.

BEGIN;

CREATE FUNCTION public.developer_tables()
RETURNS TABLE (name text, row_count bigint, exact boolean, size_bytes bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  t record;
BEGIN
  FOR t IN
    SELECT c.oid, c.relname::text AS relname, c.reltuples
    FROM pg_catalog.pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
    ORDER BY c.relname
  LOOP
    name := t.relname;
    size_bytes := pg_catalog.pg_total_relation_size(t.oid);
    -- Counting a large table reads all of it: the server's own estimate is enough there.
    exact := t.reltuples < 200000;
    IF exact THEN
      EXECUTE format('SELECT count(*) FROM public.%I', t.relname) INTO row_count;
    ELSE
      row_count := t.reltuples::bigint;
    END IF;
    RETURN NEXT;
  END LOOP;
END;
$$;

-- `p_match`: {"column": "value"} for the row with this key. `p_full`: whole values; a list shows their beginning.
-- Null when there is no such table. Every value is text, in the order of `columns`; the value of a hidden column is
-- an empty text when there is one, and null when there is none.
CREATE FUNCTION public.developer_table_page(
  p_table text,
  p_search text DEFAULT NULL,
  p_sort text DEFAULT NULL,
  p_descending boolean DEFAULT true,
  p_limit integer DEFAULT 25,
  p_offset bigint DEFAULT 0,
  p_match jsonb DEFAULT NULL,
  p_full boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_oid oid;
  v_table text;
  v_columns jsonb := '[]'::jsonb;
  v_values text[] := '{}';
  v_labels text[] := '{}';
  v_searched text[] := '{}';
  v_where text[] := '{}';
  v_key text[] := '{}';
  v_sort text;
  v_sort_name text;
  v_first_time text;
  v_label text;
  v_estimate real;
  v_filter text;
  v_total bigint;
  v_exact boolean := true;
  v_rows jsonb;
  c record;
BEGIN
  SELECT k.oid, k.relname, k.reltuples INTO v_oid, v_table, v_estimate
  FROM pg_catalog.pg_class k
  WHERE k.relnamespace = 'public'::regnamespace AND k.relkind IN ('r', 'p') AND k.relname = p_table;
  IF v_oid IS NULL THEN RETURN NULL; END IF;

  FOR c IN
    SELECT a.attname::text AS name, pg_catalog.format_type(a.atttypid, NULL) AS type, pg_catalog.format_type(a.atttypid, a.atttypmod) AS exact_type, a.attnotnull AS required,
      EXISTS (SELECT 1 FROM pg_catalog.pg_index i WHERE i.indrelid = v_oid AND i.indisprimary AND a.attnum = ANY (i.indkey)) AS is_key,
      CASE
        WHEN a.attname ~* '(password|secret|token|hash)' THEN 'secret'
        WHEN (v_table, a.attname) IN (('messages', 'body'), ('message_revisions', 'body'), ('personal_notes', 'body'),
          ('translation_texts', 'source'), ('translations', 'text')) THEN 'private'
      END AS hidden,
      r.schema AS ref_schema, r.tbl AS ref_table, r.col AS ref_column, r.oid AS ref_oid
    FROM pg_catalog.pg_attribute a
    LEFT JOIN LATERAL (
      SELECT f.oid, n.nspname::text AS schema, f.relname::text AS tbl, fa.attname::text AS col
      FROM pg_catalog.pg_constraint k
      JOIN pg_catalog.pg_class f ON f.oid = k.confrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = f.relnamespace
      JOIN pg_catalog.pg_attribute fa ON fa.attrelid = k.confrelid AND fa.attnum = k.confkey[1]
      WHERE k.conrelid = v_oid AND k.contype = 'f' AND k.conkey = ARRAY[a.attnum]
      ORDER BY k.oid LIMIT 1
    ) r ON true
    WHERE a.attrelid = v_oid AND a.attnum > 0 AND NOT a.attisdropped
    ORDER BY a.attnum
  LOOP
    v_label := NULL;
    IF c.hidden IS NOT NULL THEN
      v_values := v_values || format('CASE WHEN t.%I IS NULL THEN NULL ELSE '''' END', c.name);
    ELSE
      v_values := v_values || CASE WHEN p_full OR c.is_key THEN format('to_jsonb(t.%I) #>> ''{}''', c.name)
        ELSE format('left(to_jsonb(t.%I) #>> ''{}'', 160)', c.name) END;
      v_searched := v_searched || format('t.%I::text ILIKE $1', c.name);
      IF c.is_key THEN v_key := v_key || format('t.%I', c.name); END IF;
      IF c.name = p_sort AND c.type NOT IN ('json', 'jsonb') THEN v_sort_name := c.name; END IF;
      IF c.type LIKE 'timestamp%' AND (v_first_time IS NULL OR c.name = 'created_at') THEN v_first_time := c.name; END IF;
      IF c.ref_schema = 'public' THEN
        SELECT a.attname INTO v_label
        FROM pg_catalog.pg_attribute a
        JOIN unnest(ARRAY['name', 'full_name', 'plate_number', 'title', 'subject', 'card_number', 'trip_number', 'ticket_number', 'number']) WITH ORDINALITY AS w (name, place) ON w.name = a.attname
        WHERE a.attrelid = c.ref_oid AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY w.place LIMIT 1;
      END IF;
      -- Matched as the column's own type, so its index is used.
      IF p_match ? c.name THEN v_where := v_where || format('t.%I = CAST(%L AS %s)', c.name, p_match ->> c.name, c.exact_type); END IF;
    END IF;
    v_labels := v_labels || CASE WHEN v_label IS NULL THEN 'NULL'
      ELSE format('(SELECT left(r.%I::text, 80) FROM public.%I r WHERE r.%I = t.%I LIMIT 1)', v_label, c.ref_table, c.ref_column, c.name) END;
    v_columns := v_columns || jsonb_build_object('name', c.name, 'type', c.type, 'key', c.is_key, 'required', c.required, 'hidden', c.hidden,
      'references', CASE WHEN c.ref_table IS NOT NULL THEN jsonb_build_object('schema', c.ref_schema, 'table', c.ref_table, 'column', c.ref_column) END);
  END LOOP;

  IF p_match IS NOT NULL THEN
    -- Every column asked for must be one that can be matched: a hidden or unknown one finds nothing.
    IF p_match = '{}'::jsonb OR cardinality(v_where) <> (SELECT count(*) FROM jsonb_object_keys(p_match)) THEN v_where := ARRAY['false']; END IF;
  ELSIF coalesce(btrim(p_search), '') <> '' THEN
    v_where := ARRAY[CASE WHEN cardinality(v_searched) = 0 THEN 'false' ELSE '(' || array_to_string(v_searched, ' OR ') || ')' END];
  END IF;
  v_filter := CASE WHEN cardinality(v_where) > 0 THEN ' WHERE ' || array_to_string(v_where, ' AND ') ELSE '' END;

  -- The newest first, unless a column was chosen; then by the key, so a row is never on two pages.
  v_sort_name := coalesce(v_sort_name, v_first_time);
  v_sort := concat_ws(', ', CASE WHEN v_sort_name IS NOT NULL THEN format('t.%I %s NULLS LAST', v_sort_name, CASE WHEN p_descending THEN 'DESC' ELSE 'ASC' END) END,
    nullif(array_to_string(v_key, ', '), ''), 't.ctid');

  BEGIN
    IF v_filter = '' AND v_estimate >= 200000 THEN
      v_total := v_estimate::bigint;
      v_exact := false;
    ELSE
      EXECUTE format('SELECT count(*) FROM public.%I t%s', v_table, v_filter) INTO v_total
      USING '%' || replace(replace(replace(btrim(p_search), '\', '\\'), '%', '\%'), '_', '\_') || '%';
    END IF;
    EXECUTE format(
      'SELECT coalesce(jsonb_agg(jsonb_build_object(''values'', to_jsonb(ARRAY[%s]::text[]), ''labels'', to_jsonb(ARRAY[%s]::text[])) ORDER BY t.row_place), ''[]''::jsonb)
       FROM (SELECT t.*, row_number() OVER () AS row_place FROM (SELECT t.* FROM public.%I t%s ORDER BY %s LIMIT %s OFFSET %s) t) t',
      array_to_string(v_values, ', '), array_to_string(v_labels, ', '), v_table, v_filter, v_sort,
      least(greatest(p_limit, 1), 100), greatest(p_offset, 0)
    ) INTO v_rows
    USING '%' || replace(replace(replace(btrim(p_search), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  EXCEPTION WHEN data_exception THEN
    -- A key that cannot be one of this table's (a word where an id is expected): there is no such row.
    v_total := 0;
    v_rows := '[]'::jsonb;
  END;

  RETURN jsonb_build_object('table', v_table, 'columns', v_columns, 'sort', v_sort_name, 'total', v_total, 'exact', v_exact, 'rows', v_rows);
END;
$$;

REVOKE ALL ON FUNCTION public.developer_tables() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.developer_table_page(text, text, text, boolean, integer, bigint, jsonb, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.developer_tables() TO service_role;
GRANT EXECUTE ON FUNCTION public.developer_table_page(text, text, text, boolean, integer, bigint, jsonb, boolean) TO service_role;

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261228220000', 'developer_tables') ON CONFLICT DO NOTHING;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Rollback:
--   BEGIN;
--   DROP FUNCTION public.developer_table_page(text, text, text, boolean, integer, bigint, jsonb, boolean);
--   DROP FUNCTION public.developer_tables();
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261228220000';
--   COMMIT;
