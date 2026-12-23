-- A record, inside the database, of which migration files were applied (2026-12-23).
--
-- Until now nothing in the database said so, and two files from 2026-12-17 had been missed unnoticed. Same table the
-- Supabase CLI uses (supabase_migrations.schema_migrations), so `supabase migration list` / `db push` can read it later.
-- The rows below were checked against the live database (tables, columns, indexes, triggers, constraints, grants and
-- function bodies) on 2026-12-23; files whose objects were later replaced or removed by a newer file count as applied.
--
-- From now on every migration ends, before its COMMIT, with its own row:
--   INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('<version>', '<name>') ON CONFLICT DO NOTHING;
-- src/lib/supabase/migrations.test.ts fails when a newer file does not.
--
-- Not reachable by the app: no grants to anon, authenticated or service_role, and the schema is not exposed by the API.
-- Rollback: DROP TABLE supabase_migrations.schema_migrations; DROP SCHEMA supabase_migrations;

BEGIN;

CREATE SCHEMA IF NOT EXISTS supabase_migrations;
REVOKE ALL ON SCHEMA supabase_migrations FROM PUBLIC;
CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (
  version    text PRIMARY KEY,
  statements text[],
  name       text
);
REVOKE ALL ON supabase_migrations.schema_migrations FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES
  ('20261205090000', 'registration_requests'),
  ('20261205120000', 'registration_email_or_phone'),
  ('20261205150000', 'registration_admin_approval_only'),
  ('20261205170000', 'registration_username_pre_approval'),
  ('20261205190000', 'registration_generated_username'),
  ('20261205210000', 'branches'),
  ('20261205220000', 'admin_page_tables'),
  ('20261205230000', 'branches_rls'),
  ('20261206090000', 'admin_communications'),
  ('20261206130000', 'supervisor_tracking'),
  ('20261206150000', 'role_communications'),
  ('20261206170000', 'tracking_test_region'),
  ('20261206190000', 'trip_notes'),
  ('20261206210000', 'tracking_gps_health'),
  ('20261206230000', 'notification_reads'),
  ('20261206250000', 'admin_notification_sources'),
  ('20261206270000', 'support_tickets'),
  ('20261206280000', 'audit_events'),
  ('20261206290000', 'live_camera'),
  ('20261206310000', 'maintenance_workshops_trips'),
  ('20261207090000', 'followup_pages'),
  ('20261208090000', 'registration_device_handoff'),
  ('20261209090000', 'worker_trips_live_camera'),
  ('20261209100000', 'worker_task_workflow'),
  ('20261209120000', 'excellence_dashboard'),
  ('20261209140000', 'task_types_catalog'),
  ('20261209150000', 'worker_check_function_grants'),
  ('20261209160000', 'task_type_name_snapshot'),
  ('20261209170000', 'task_type_photo_minimums'),
  ('20261209180000', 'assigned_tasks'),
  ('20261210120000', 'report_downloads'),
  ('20261210150000', 'card_update_requests'),
  ('20261210170000', 'driver_trips'),
  ('20261212090000', 'task_type_time_and_branch'),
  ('20261212120000', 'vault'),
  ('20261212140000', 'trip_purpose'),
  ('20261212160000', 'assigned_task_due_date'),
  ('20261213100000', 'delay_monitoring'),
  ('20261213140000', 'test_maintenance_cards'),
  ('20261213160000', 'branch_delete_single_supervisor'),
  ('20261213180000', 'fault_types_catalog'),
  ('20261215090000', 'branch_isolation'),
  ('20261215100000', 'car_washes'),
  ('20261215110000', 'notification_acks_counters'),
  ('20261216090000', 'server_held_display_name'),
  ('20261216100000', 'cron_log_retention'),
  ('20261216110000', 'account_directory'),
  ('20261216120000', 'gps_retention'),
  ('20261216130000', 'system_monitoring'),
  ('20261216140000', 'latest_location_speeds'),
  ('20261217090000', 'activity_feed_index'),
  ('20261217100000', 'aggregate_reads'),
  ('20261217110000', 'message_mark_read_once'),
  ('20261217130000', 'field_communications'),
  ('20261217140000', 'communication_attachments'),
  ('20261217150000', 'branch_evaluations'),
  ('20261217160000', 'fault_min_hours'),
  ('20261219120000', 'evaluation_targets_followup_rating'),
  ('20261219140000', 'car_wash_role'),
  ('20261219160000', 'car_wash_all_sakaka'),
  ('20261219180000', 'remove_task_difficulty'),
  ('20261219200000', 'field_reach_restricted'),
  ('20261219220000', 'image_retention'),
  ('20261219230000', 'developer_chat_admin_only'),
  ('20261220090000', 'evaluation_scope'),
  ('20261220100000', 'task_type_evaluated'),
  ('20261220110000', 'evaluation_points_ten_stars'),
  ('20261220120000', 'followup_points'),
  ('20261220130000', 'followup_stars'),
  ('20261220150000', 'task_operations'),
  ('20261220190000', 'priority_tasks'),
  ('20261220210000', 'work_shifts'),
  ('20261220220000', 'record_unevaluated_tasks'),
  ('20261220230000', 'carwash_worker_communications'),
  ('20261221100000', 'car_wash_multiple_active_tasks'),
  ('20261221120000', 'task_final_description'),
  ('20261221150000', 'task_type_images'),
  ('20261221160000', 'profile_pictures'),
  ('20261221180000', 'chat_replies_forwards'),
  ('20261221200000', 'live_updates'),
  ('20261221210000', 'live_updates_targeted'),
  ('20261222100000', 'worker_report_activity'),
  ('20261222150000', 'applications_department'),
  ('20261222170000', 'assigned_task_holds_and_start_time'),
  ('20261222180000', 'followup_worker_chat'),
  ('20261222200000', 'supervisor_account_inventory'),
  ('20261222210000', 'group_chats'),
  ('20261222220000', 'rating_scale_ten'),
  ('20261223100000', 'chat_archive_moderation'),
  ('20261223101000', 'chat_pins'),
  ('20261223110000', 'evaluation_appeals'),
  ('20261223113000', 'evaluation_appeals_read'),
  ('20261223120000', 'account_lifecycle'),
  ('20261223140000', 'vehicle_fault_reports'),
  ('20261223160000', 'inventory_supervisor_only'),
  ('20261223170000', 'assigned_task_location'),
  ('20261223180000', 'appeal_anytime'),
  ('20261223190000', 'account_ban_finite_date'),
  ('20261223200000', 'chat_list_reads'),
  ('20261223201000', 'migration_ledger')
ON CONFLICT (version) DO NOTHING;

COMMIT;
