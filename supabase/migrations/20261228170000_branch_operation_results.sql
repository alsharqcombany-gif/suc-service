-- The branch completion rate covers all of a branch's work, not only its maintenance cards (user request 2026-12-28).
--
-- One operation is counted once:
--   card  a maintenance card (the Maintenance Supervisor's work); test cards are left out;
--   task  a task assigned by the Admin or a Supervisor, with every trip made for it;
--   work  a task a Worker or a Car Wash account started themselves (cancelled ones are left out);
--   trip  a trip that serves no assigned task.
-- Each has the moment it was finished (done_at) and the first moment something went wrong with it (issue_at), from the
-- rules the system already applies:
--   card  past its expected completion (as extended), or a delay raised by the delay monitor (one that ended with an
--         approved extension does not count);
--   task  past its due date, a star taken off for not accepting it in time, or an issue on one of its trips;
--   work  longer than the time allotted to its type (holds are not part of it), or rejected in review;
--   trip  past its expected arrival, a road incident, or not ended by its traveler (close_reason).
-- In each window [p_from[n], p_to[n]] an operation counts when it was finished in it (clean, or with an issue), or when
-- it was still open at its end with an issue already (late). Open work with no issue does not count yet.
-- Branch: the card's or the task's own; a trip's branch at its start; a Worker's current server-held branch, as in
-- the evaluations.
--
-- Returns [[branch_id, role, window (from 0), clean, issues, late], ...] as one value: rows would be cut at 1,000.
-- Read-only, STABLE, service_role only; SECURITY DEFINER for auth.users, as branch_directory_stats. No table, policy or
-- data change. branch_directory_stats stays for the app version before this one. Safe to re-run. Rollback: end of file.

BEGIN;

CREATE OR REPLACE FUNCTION public.branch_operation_results(p_from timestamptz[], p_to timestamptz[])
RETURNS json
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH windows AS MATERIALIZED (
    SELECT (w.n - 1)::integer AS slot, w.f, w.t FROM unnest(p_from, p_to) WITH ORDINALITY AS w (f, t, n)
  ),
  bounds AS MATERIALIZED (SELECT min(f) AS lo, max(t) AS hi FROM windows),
  people AS MATERIALIZED (
    SELECT u.id, lower(u.raw_app_meta_data ->> 'role') AS role,
           CASE WHEN u.raw_app_meta_data ->> 'branch_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                THEN lower(u.raw_app_meta_data ->> 'branch_id')::uuid END AS branch_id
    FROM auth.users u
  ),
  card_delays AS (
    SELECT d.card_id, min(d.detected_at) AS issue_at FROM public.delays d
    WHERE d.kind = 'maintenance' AND d.resolution IS DISTINCT FROM 'extension'
    GROUP BY d.card_id
  ),
  road_incidents AS (
    SELECT d.trip_id, min(d.detected_at) AS issue_at FROM public.delays d WHERE d.kind = 'road' GROUP BY d.trip_id
  ),
  trips AS MATERIALIZED (
    SELECT t.assigned_task_id, coalesce(t.branch_id, p.branch_id, v.branch_id) AS branch_id,
           coalesce(t.traveler_role, p.role, 'driver') AS role, t.ended_at AS done_at,
           least(CASE WHEN t.expected_arrival_at < coalesce(t.ended_at, 'infinity') THEN t.expected_arrival_at END,
                 CASE WHEN t.close_reason IS NOT NULL THEN t.ended_at END, i.issue_at) AS issue_at
    FROM public.trips t
    CROSS JOIN bounds b
    LEFT JOIN people p ON p.id = t.driver_id
    LEFT JOIN public.vehicles v ON v.id = t.vehicle_id
    LEFT JOIN public.maintenance_cards c ON c.id = t.maintenance_card_id
    LEFT JOIN road_incidents i ON i.trip_id = t.id
    WHERE t.started_at IS NOT NULL AND (t.ended_at IS NULL OR t.ended_at >= b.lo) AND c.is_test IS NOT TRUE
  ),
  task_trips AS (
    SELECT t.assigned_task_id, min(t.issue_at) AS issue_at FROM trips t WHERE t.assigned_task_id IS NOT NULL GROUP BY t.assigned_task_id
  ),
  missed_offers AS (
    SELECT o.task_id, min(o.resolved_at) AS issue_at FROM public.assigned_task_offers o WHERE o.penalty_stars > 0 GROUP BY o.task_id
  ),
  holds AS (
    -- A hold still running (no end, or an end to come) makes held infinite: that task is not late now.
    SELECT h.report_id, sum(CASE WHEN coalesce(h.ended_at, h.ends_at, 'infinity') > b.hi THEN 1e9 ELSE extract(epoch FROM coalesce(h.ended_at, h.ends_at) - h.started_at) END) AS held
    FROM public.work_task_holds h CROSS JOIN bounds b
    WHERE h.status = 'granted' AND h.report_id IS NOT NULL
    GROUP BY h.report_id
  ),
  operations AS (
    SELECT c.branch_id, 'supervisor' AS role, c.closed_at AS done_at,
           least(CASE WHEN c.due_at < coalesce(c.closed_at, 'infinity') THEN c.due_at END, d.issue_at) AS issue_at
    FROM public.maintenance_cards c
    CROSS JOIN bounds b
    LEFT JOIN card_delays d ON d.card_id = c.id
    WHERE c.is_test = false AND (c.closed_at IS NULL OR c.closed_at >= b.lo)
    UNION ALL
    SELECT a.branch_id, coalesce(p.role, 'worker'), a.completed_at,
           least(CASE WHEN a.due_at < coalesce(a.completed_at, 'infinity') THEN a.due_at END, o.issue_at, t.issue_at)
    FROM public.assigned_tasks a
    CROSS JOIN bounds b
    LEFT JOIN people p ON p.id = coalesce(a.completed_by, a.started_by, a.assignee_id)
    LEFT JOIN public.maintenance_cards c ON c.id = a.maintenance_card_id
    LEFT JOIN missed_offers o ON o.task_id = a.id
    LEFT JOIN task_trips t ON t.assigned_task_id = a.id
    WHERE (a.completed_at IS NULL OR a.completed_at >= b.lo) AND c.is_test IS NOT TRUE
    UNION ALL
    SELECT p.branch_id, coalesce(p.role, 'worker'), CASE WHEN r.status <> 'in_progress' THEN r.completed_at END,
           CASE WHEN r.status = 'in_progress' THEN r.started_at + make_interval(secs => (r.allotted_minutes * 60 + coalesce(h.held, 0))::double precision)
                WHEN r.status = 'rejected' OR r.duration_minutes > r.allotted_minutes THEN r.completed_at END
    FROM public.worker_work_reports r
    CROSS JOIN bounds b
    JOIN people p ON p.id = r.worker_id
    LEFT JOIN holds h ON h.report_id = r.id AND r.status = 'in_progress'
    WHERE r.status <> 'cancelled' AND (r.status = 'in_progress' OR r.completed_at >= b.lo)
    UNION ALL
    SELECT t.branch_id, t.role, t.done_at, t.issue_at FROM trips t WHERE t.assigned_task_id IS NULL
  ),
  counted AS (
    SELECT o.branch_id, o.role, w.slot,
           (count(*) FILTER (WHERE o.done_at <= w.t AND (o.issue_at IS NULL OR o.issue_at > o.done_at)))::integer AS clean,
           (count(*) FILTER (WHERE o.done_at <= w.t AND o.issue_at <= o.done_at))::integer AS issues,
           (count(*) FILTER (WHERE o.done_at IS NULL OR o.done_at > w.t))::integer AS late
    FROM operations o
    JOIN windows w ON (o.done_at >= w.f AND o.done_at <= w.t) OR ((o.done_at IS NULL OR o.done_at > w.t) AND o.issue_at <= w.t)
    WHERE o.branch_id IS NOT NULL
    GROUP BY o.branch_id, o.role, w.slot
  )
  SELECT coalesce(json_agg(json_build_array(branch_id, role, slot, clean, issues, late) ORDER BY branch_id, role, slot), '[]'::json) FROM counted;
$$;
REVOKE ALL ON FUNCTION public.branch_operation_results(timestamptz[], timestamptz[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.branch_operation_results(timestamptz[], timestamptz[]) TO service_role;

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261228170000', 'branch_operation_results') ON CONFLICT DO NOTHING;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Rollback:
--   BEGIN;
--   DROP FUNCTION public.branch_operation_results(timestamptz[], timestamptz[]);
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261228170000';
--   COMMIT;
