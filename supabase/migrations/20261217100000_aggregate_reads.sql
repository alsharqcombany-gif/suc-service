-- Counts, averages and totals computed in the database (performance phase 1, 2026-12-17).
--
-- Before, four server paths read whole row sets only to count or average them in the app
-- (measured on suc-services, best of 5):
--   * worker ratings (branch page, member profile): every rated task of the workers, 105 rows /
--     6.9 KB for the largest branch, 641 rows / 41.9 KB for all workers, capped at 20,000 rows;
--   * worker review list: every submitted report (up to 20,000) plus every account, 1,283 rows / 180.6 KB;
--   * odometer hints on the Driver trip form: every trip with a reading of the branch's vehicles,
--     514 rows / 54.4 KB, capped at 5,000;
--   * branch directory: Worker/Supervisor accounts, cards of the last 60 days, vehicle supervisors
--     and open delays, 650 rows / 134 KB in 4 requests.
-- Each function below returns one row per worker, vehicle or branch with exactly the figures the
-- app computed (the app keeps its own arithmetic: rates and averages are still divided in
-- TypeScript, so rounding is unchanged). Timestamps are truncated to milliseconds before they are
-- compared, as JavaScript's Date.parse does, so every boundary case is decided the same way.
--
-- Read-only, STABLE, service_role only (as account_directory and latest_location_speeds); no table,
-- policy, grant or data changes. The app falls back to its previous queries while a function is
-- missing (PGRST202), so code and migration can be deployed in either order.
-- Rollback:
--   DROP FUNCTION IF EXISTS public.worker_rating_totals(uuid[]);
--   DROP FUNCTION IF EXISTS public.worker_report_counts(text[]);
--   DROP FUNCTION IF EXISTS public.vehicle_last_odometers(uuid[]);
--   DROP FUNCTION IF EXISTS public.branch_directory_stats(timestamptz, integer, integer);

BEGIN;

-- Sum and count of the ratings each worker received (the app divides: average = sum / count).
-- Served by worker_work_reports_worker_idx (worker_id, created_at DESC).
CREATE OR REPLACE FUNCTION public.worker_rating_totals(p_worker_ids uuid[])
RETURNS TABLE (worker_id uuid, rating_sum bigint, rated integer)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT r.worker_id, sum(r.rating)::bigint, count(*)::integer
  FROM public.worker_work_reports r
  WHERE r.worker_id = ANY (p_worker_ids) AND r.rating IS NOT NULL
  GROUP BY r.worker_id;
$$;

-- Submitted reports per worker: how many in `p_statuses`, and how many of them are pending.
CREATE OR REPLACE FUNCTION public.worker_report_counts(p_statuses text[])
RETURNS TABLE (worker_id uuid, pending integer, total integer)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT r.worker_id, (count(*) FILTER (WHERE r.status = 'pending'))::integer, count(*)::integer
  FROM public.worker_work_reports r
  WHERE r.status = ANY (p_statuses)
  GROUP BY r.worker_id;
$$;

-- Highest odometer reading (departure or arrival) recorded on any trip of each vehicle.
-- Readings are 0-9,999,999 (trips check), so this equals the app's max starting from 0.
-- Served by trips_vehicle_idx (vehicle_id, created_at DESC).
CREATE OR REPLACE FUNCTION public.vehicle_last_odometers(p_vehicle_ids uuid[])
RETURNS TABLE (vehicle_id uuid, odometer_km integer)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT t.vehicle_id, max(GREATEST(t.start_odometer_km, t.end_odometer_km))
  FROM public.trips t
  WHERE t.vehicle_id = ANY (p_vehicle_ids)
    AND (t.start_odometer_km IS NOT NULL OR t.end_odometer_km IS NOT NULL)
  GROUP BY t.vehicle_id;
$$;

-- The Admin branch directory's per-branch figures in one row per branch:
--   workers / supervisor_accounts: active (not banned at p_now) Worker and Supervisor accounts by
--     their server-held branch (app_metadata.branch_id, a UUID); supervisors ordered by id;
--   vehicle_supervisors: the branch's vehicle supervisors in order of their first vehicle (by id);
--   delayed_vehicles: distinct vehicles with an open delay;
--   completion (features/branches/performance.ts, completionIn): for each of the last p_trend_days
--     days the cards handled in the p_window_days window ending then and how many of them closed
--     in it (oldest first, the last one ends at p_now), and the same for the previous window.
-- SECURITY DEFINER for auth.users, as account_directory.
CREATE OR REPLACE FUNCTION public.branch_directory_stats(p_now timestamptz, p_window_days integer, p_trend_days integer)
RETURNS TABLE (
  branch_id uuid,
  workers integer,
  supervisor_accounts uuid[],
  vehicle_supervisors uuid[],
  delayed_vehicles integer,
  daily_handled integer[],
  daily_completed integer[],
  previous_handled integer,
  previous_completed integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  -- Completion, as features/branches/performance.ts computes it. Ages are milliseconds before p_now
  -- (timestamps truncated to milliseconds, as Date.parse). Day j (0 = the window ending now, up to
  -- p_trend_days - 1 days back) covers ages [j*D, j*D + W]. A card counts as handled on the days
  -- j with j*D <= opened_age and (still open or closed_age <= j*D + W), and as completed on the
  -- days with closed_age - W <= j*D <= closed_age: one unbroken run of days each, so each card
  -- adds +1 where its run starts and -1 after it ends, and a running sum gives every day's count.
  WITH recent_cards AS MATERIALIZED (
    SELECT c.branch_id,
           (extract(epoch FROM p_now - date_trunc('milliseconds', c.opened_at)) * 1000)::bigint AS opened_age,
           (extract(epoch FROM p_now - date_trunc('milliseconds', c.closed_at)) * 1000)::bigint AS closed_age
    FROM public.maintenance_cards c
    WHERE c.is_test = false
      AND c.opened_at <= p_now
      AND (c.closed_at IS NULL OR c.closed_at >= p_now - make_interval(secs => (p_window_days + p_trend_days)::double precision * 86400))
  ),
  card_days AS (
    SELECT c.branch_id,
           GREATEST(CASE WHEN c.closed_age IS NULL THEN 0 ELSE ceil((c.closed_age - w.ms)::numeric / d.ms)::integer END, 0) AS handled_from,
           LEAST(floor(c.opened_age::numeric / d.ms)::integer, p_trend_days - 1) AS handled_to,
           GREATEST(ceil((c.closed_age - w.ms)::numeric / d.ms)::integer, 0) AS completed_from,
           LEAST(floor(c.closed_age::numeric / d.ms)::integer, floor(c.opened_age::numeric / d.ms)::integer, p_trend_days - 1) AS completed_to,
           c.opened_age, c.closed_age, w.ms AS window_ms
    FROM recent_cards c
    CROSS JOIN (SELECT 86400000::bigint AS ms) d
    CROSS JOIN (SELECT p_window_days::bigint * 86400000 AS ms) w
  ),
  steps AS (
    SELECT branch_id, handled_from AS day, 1 AS handled, 0 AS completed FROM card_days WHERE handled_from <= handled_to
    UNION ALL SELECT branch_id, handled_to + 1, -1, 0 FROM card_days WHERE handled_from <= handled_to
    -- GREATEST/LEAST skip NULLs, so open cards (no closed_age) are left out of completed explicitly.
    UNION ALL SELECT branch_id, completed_from, 0, 1 FROM card_days WHERE closed_age IS NOT NULL AND completed_from <= completed_to
    UNION ALL SELECT branch_id, completed_to + 1, 0, -1 FROM card_days WHERE closed_age IS NOT NULL AND completed_from <= completed_to
  ),
  step_totals AS (
    SELECT branch_id, day, sum(handled)::integer AS handled, sum(completed)::integer AS completed
    FROM steps GROUP BY branch_id, day
  ),
  days AS (
    SELECT b.id AS branch_id, j AS day,
           (sum(COALESCE(t.handled, 0)) OVER (PARTITION BY b.id ORDER BY j))::integer AS handled,
           (sum(COALESCE(t.completed, 0)) OVER (PARTITION BY b.id ORDER BY j))::integer AS completed
    FROM public.branches b
    CROSS JOIN generate_series(0, p_trend_days - 1) AS j
    LEFT JOIN step_totals t ON t.branch_id = b.id AND t.day = j
  ),
  previous AS (
    -- The window before: ages [W + 1 ms, 2W].
    SELECT c.branch_id,
           (count(*) FILTER (WHERE c.opened_age >= c.window_ms + 1 AND (c.closed_age IS NULL OR c.closed_age <= 2 * c.window_ms)))::integer AS handled,
           (count(*) FILTER (WHERE c.closed_age >= c.window_ms + 1 AND c.closed_age <= 2 * c.window_ms AND c.opened_age >= c.window_ms + 1))::integer AS completed
    FROM card_days c
    GROUP BY c.branch_id
  ),
  completion_by_branch AS (
    SELECT d.branch_id,
           array_agg(d.handled ORDER BY d.day DESC) AS daily_handled,
           array_agg(d.completed ORDER BY d.day DESC) AS daily_completed,
           COALESCE(max(p.handled), 0) AS previous_handled,
           COALESCE(max(p.completed), 0) AS previous_completed
    FROM days d
    LEFT JOIN previous p ON p.branch_id = d.branch_id
    GROUP BY d.branch_id
  ),
  staff AS (
    SELECT u.id, u.raw_app_meta_data ->> 'role' AS role, lower(u.raw_app_meta_data ->> 'branch_id')::uuid AS branch_id
    FROM auth.users u
    WHERE u.raw_app_meta_data ->> 'role' IN ('worker', 'supervisor')
      AND jsonb_typeof(u.raw_app_meta_data -> 'branch_id') = 'string'
      AND u.raw_app_meta_data ->> 'branch_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      AND (u.banned_until IS NULL OR date_trunc('milliseconds', u.banned_until) <= p_now)
  ),
  staff_by_branch AS (
    SELECT s.branch_id,
           (count(*) FILTER (WHERE s.role = 'worker'))::integer AS workers,
           array_agg(s.id ORDER BY s.id) FILTER (WHERE s.role = 'supervisor') AS supervisor_accounts
    FROM staff s
    GROUP BY s.branch_id
  ),
  vehicle_supervisors AS (
    SELECT DISTINCT ON (v.branch_id, v.supervisor_id) v.branch_id, v.supervisor_id, v.id AS first_vehicle
    FROM public.vehicles v
    WHERE v.supervisor_id IS NOT NULL
    ORDER BY v.branch_id, v.supervisor_id, v.id
  ),
  supervisors_by_branch AS (
    SELECT branch_id, array_agg(supervisor_id ORDER BY first_vehicle) AS vehicle_supervisors
    FROM vehicle_supervisors
    GROUP BY branch_id
  ),
  delayed AS (
    SELECT d.branch_id, count(DISTINCT d.vehicle_id)::integer AS delayed_vehicles
    FROM public.delays d
    WHERE d.status <> 'resolved' AND d.branch_id IS NOT NULL AND d.vehicle_id IS NOT NULL
    GROUP BY d.branch_id
  )
  SELECT b.id,
         COALESCE(s.workers, 0),
         COALESCE(s.supervisor_accounts, '{}'),
         COALESCE(v.vehicle_supervisors, '{}'),
         COALESCE(d.delayed_vehicles, 0),
         c.daily_handled,
         c.daily_completed,
         c.previous_handled,
         c.previous_completed
  FROM public.branches b
  LEFT JOIN staff_by_branch s ON s.branch_id = b.id
  LEFT JOIN supervisors_by_branch v ON v.branch_id = b.id
  LEFT JOIN delayed d ON d.branch_id = b.id
  LEFT JOIN completion_by_branch c ON c.branch_id = b.id;
$$;

REVOKE ALL ON FUNCTION public.worker_rating_totals(uuid[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.worker_report_counts(text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.vehicle_last_odometers(uuid[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.branch_directory_stats(timestamptz, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.worker_rating_totals(uuid[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.worker_report_counts(text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.vehicle_last_odometers(uuid[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.branch_directory_stats(timestamptz, integer, integer) TO service_role;

COMMIT;
