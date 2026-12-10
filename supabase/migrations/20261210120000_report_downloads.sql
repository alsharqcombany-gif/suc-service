-- Report download history (التقارير السابقة).
--
-- Requested by the user on 2026-12-10. User decisions:
--   * "Previous reports" lists the reports each person downloaded with
--     "Download current report", kept in the database (any device).
--   * Downloading one again gives an exact copy of what was downloaded then,
--     even if the data changed since. The copy keeps any financial figures it
--     had, even if the person later loses `reports:financial`.
--   Not decided (not built): deleting entries, sharing them, or a retention
--   limit.
--
-- Contents:
--   1. report_downloads (server-only): who downloaded which report (tab,
--      month, branch filter, role filter) and when, with the printed report
--      itself as JSON (`document`). The app builds the document on the server
--      from data the person is authorized to see; the browser never sends it.
--      Rows are never changed; each person reads only their own rows.
--
-- Access model unchanged: RLS forced, no policies, service_role only; the app
-- authorizes `reports:view` and filters by the caller's user id.
--
-- Requires nothing beyond auth.users. Apply BEFORE deploying the app version
-- that uses the table (until then the page shows the history as unavailable
-- and downloads still print, without being recorded). Safe to re-run.
-- Rollback: end of file.

BEGIN;

CREATE TABLE IF NOT EXISTS public.report_downloads (
  id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             uuid        NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  tab                 text        NOT NULL CHECK (tab IN ('overview', 'employees')),
  month               text        NOT NULL CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  branch_id           uuid,
  branch_name         text        CHECK (branch_name IS NULL OR char_length(branch_name) <= 200),
  employee_role       text        CHECK (employee_role IS NULL OR employee_role IN ('supervisor', 'worker', 'driver', 'followup')),
  title               text        NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  includes_financial  boolean     NOT NULL,
  document            jsonb       NOT NULL CHECK (jsonb_typeof(document) = 'object' AND octet_length(document::text) <= 5000000),
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS report_downloads_user_idx ON public.report_downloads (user_id, created_at DESC);

ALTER TABLE public.report_downloads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.report_downloads FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.report_downloads FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.report_downloads TO service_role;
REVOKE UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES ON public.report_downloads FROM service_role;

COMMIT;

-- Rollback (the download history is lost):
--   BEGIN;
--   DROP TABLE public.report_downloads;
--   COMMIT;
