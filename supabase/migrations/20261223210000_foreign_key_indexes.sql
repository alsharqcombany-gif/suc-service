-- An index for each of the 78 foreign keys that had none (2026-12-23).
--
-- Without one, deleting or re-keying a parent row (an account purge touches most of these) scans the whole child table,
-- and so does listing rows by that column. Nullable columns get a partial index: the foreign key check never looks for NULL.
-- Additive: no data, constraint or permission changes. The tables are small, so the build locks are brief.
-- Rollback: DROP INDEX for each name below (all end in _fk_idx).

BEGIN;

CREATE INDEX IF NOT EXISTS account_status_set_by_fk_idx
  ON public.account_status (set_by) WHERE set_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS account_status_events_actor_id_fk_idx
  ON public.account_status_events (actor_id) WHERE actor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS appeal_settings_updated_by_fk_idx
  ON public.appeal_settings (updated_by) WHERE updated_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS assigned_tasks_accepted_by_fk_idx
  ON public.assigned_tasks (accepted_by) WHERE accepted_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS assigned_tasks_completed_by_fk_idx
  ON public.assigned_tasks (completed_by) WHERE completed_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS assigned_tasks_created_by_fk_idx
  ON public.assigned_tasks (created_by);
CREATE INDEX IF NOT EXISTS assigned_tasks_vehicle_id_fk_idx
  ON public.assigned_tasks (vehicle_id) WHERE vehicle_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS branch_evaluations_created_by_fk_idx
  ON public.branch_evaluations (created_by);
CREATE INDEX IF NOT EXISTS branch_evaluations_updated_by_fk_idx
  ON public.branch_evaluations (updated_by);
CREATE INDEX IF NOT EXISTS card_extension_requests_decided_by_fk_idx
  ON public.card_extension_requests (decided_by) WHERE decided_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS card_extension_requests_requested_by_fk_idx
  ON public.card_extension_requests (requested_by);
CREATE INDEX IF NOT EXISTS conversation_participants_added_by_fk_idx
  ON public.conversation_participants (added_by) WHERE added_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS conversations_archived_by_fk_idx
  ON public.conversations (archived_by) WHERE archived_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS conversations_created_by_fk_idx
  ON public.conversations (created_by);
CREATE INDEX IF NOT EXISTS delay_events_actor_id_fk_idx
  ON public.delay_events (actor_id) WHERE actor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS delay_settings_updated_by_fk_idx
  ON public.delay_settings (updated_by) WHERE updated_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS delays_reason_by_fk_idx
  ON public.delays (reason_by) WHERE reason_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS delays_resolved_by_fk_idx
  ON public.delays (resolved_by) WHERE resolved_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS evaluation_ranking_changes_history_id_fk_idx
  ON public.evaluation_ranking_changes (history_id);
CREATE INDEX IF NOT EXISTS evaluation_ranking_changes_report_id_fk_idx
  ON public.evaluation_ranking_changes (report_id);
CREATE INDEX IF NOT EXISTS inventory_items_created_by_fk_idx
  ON public.inventory_items (created_by);
CREATE INDEX IF NOT EXISTS inventory_movements_actor_id_fk_idx
  ON public.inventory_movements (actor_id);
CREATE INDEX IF NOT EXISTS inventory_movements_wallet_entry_id_fk_idx
  ON public.inventory_movements (wallet_entry_id) WHERE wallet_entry_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS maintenance_card_events_actor_id_fk_idx
  ON public.maintenance_card_events (actor_id) WHERE actor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS maintenance_cards_closed_by_fk_idx
  ON public.maintenance_cards (closed_by) WHERE closed_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS maintenance_cards_final_inspection_approved_by_fk_idx
  ON public.maintenance_cards (final_inspection_approved_by) WHERE final_inspection_approved_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS maintenance_cards_inspection_by_fk_idx
  ON public.maintenance_cards (inspection_by) WHERE inspection_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS maintenance_cards_opened_by_fk_idx
  ON public.maintenance_cards (opened_by) WHERE opened_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS maintenance_centers_created_by_fk_idx
  ON public.maintenance_centers (created_by) WHERE created_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS maintenance_fault_types_created_by_fk_idx
  ON public.maintenance_fault_types (created_by) WHERE created_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS maintenance_fault_types_updated_by_fk_idx
  ON public.maintenance_fault_types (updated_by) WHERE updated_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS maintenance_photos_uploaded_by_fk_idx
  ON public.maintenance_photos (uploaded_by);
CREATE INDEX IF NOT EXISTS maintenance_tasks_completed_by_fk_idx
  ON public.maintenance_tasks (completed_by) WHERE completed_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS message_revisions_revised_by_fk_idx
  ON public.message_revisions (revised_by) WHERE revised_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS messages_deleted_by_fk_idx
  ON public.messages (deleted_by) WHERE deleted_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS messages_edited_by_fk_idx
  ON public.messages (edited_by) WHERE edited_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS messages_event_target_fk_idx
  ON public.messages (event_target) WHERE event_target IS NOT NULL;
CREATE INDEX IF NOT EXISTS messages_sender_id_fk_idx
  ON public.messages (sender_id);
CREATE INDEX IF NOT EXISTS person_shifts_updated_by_fk_idx
  ON public.person_shifts (updated_by);
CREATE INDEX IF NOT EXISTS registration_handoffs_user_id_fk_idx
  ON public.registration_handoffs (user_id) WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS supervisor_bank_messages_entry_id_fk_idx
  ON public.supervisor_bank_messages (entry_id) WHERE entry_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS supervisor_wallet_entries_branch_id_fk_idx
  ON public.supervisor_wallet_entries (branch_id) WHERE branch_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS supervisor_wallet_entries_reversed_by_fk_idx
  ON public.supervisor_wallet_entries (reversed_by) WHERE reversed_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS support_ticket_attachments_message_id_fk_idx
  ON public.support_ticket_attachments (message_id) WHERE message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS support_ticket_attachments_uploaded_by_fk_idx
  ON public.support_ticket_attachments (uploaded_by);
CREATE INDEX IF NOT EXISTS support_ticket_messages_assigned_to_fk_idx
  ON public.support_ticket_messages (assigned_to) WHERE assigned_to IS NOT NULL;
CREATE INDEX IF NOT EXISTS support_ticket_messages_author_id_fk_idx
  ON public.support_ticket_messages (author_id);
CREATE INDEX IF NOT EXISTS support_ticket_reads_ticket_id_fk_idx
  ON public.support_ticket_reads (ticket_id);
CREATE INDEX IF NOT EXISTS support_tickets_closed_by_fk_idx
  ON public.support_tickets (closed_by) WHERE closed_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS support_tickets_last_message_by_fk_idx
  ON public.support_tickets (last_message_by) WHERE last_message_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS tracking_events_trip_id_fk_idx
  ON public.tracking_events (trip_id) WHERE trip_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS trip_notes_author_id_fk_idx
  ON public.trip_notes (author_id);
CREATE INDEX IF NOT EXISTS trip_notes_trip_id_fk_idx
  ON public.trip_notes (trip_id) WHERE trip_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS trips_branch_id_fk_idx
  ON public.trips (branch_id) WHERE branch_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS trips_closed_by_fk_idx
  ON public.trips (closed_by) WHERE closed_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS trips_destination_branch_id_fk_idx
  ON public.trips (destination_branch_id) WHERE destination_branch_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS trips_destination_center_id_fk_idx
  ON public.trips (destination_center_id) WHERE destination_center_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS vault_transactions_recorded_by_fk_idx
  ON public.vault_transactions (recorded_by);
CREATE INDEX IF NOT EXISTS vehicle_fault_categories_created_by_fk_idx
  ON public.vehicle_fault_categories (created_by) WHERE created_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS vehicle_fault_categories_updated_by_fk_idx
  ON public.vehicle_fault_categories (updated_by) WHERE updated_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS vehicle_fault_reports_linked_by_fk_idx
  ON public.vehicle_fault_reports (linked_by) WHERE linked_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS vehicle_fault_reports_reporter_id_fk_idx
  ON public.vehicle_fault_reports (reporter_id);
CREATE INDEX IF NOT EXISTS vehicle_fault_reports_supervisor_id_fk_idx
  ON public.vehicle_fault_reports (supervisor_id) WHERE supervisor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS vehicle_supervisor_assignments_changed_by_fk_idx
  ON public.vehicle_supervisor_assignments (changed_by);
CREATE INDEX IF NOT EXISTS vehicle_supervisor_assignments_new_supervisor_id_fk_idx
  ON public.vehicle_supervisor_assignments (new_supervisor_id);
CREATE INDEX IF NOT EXISTS vehicle_supervisor_assignments_previous_supervisor_id_fk_idx
  ON public.vehicle_supervisor_assignments (previous_supervisor_id) WHERE previous_supervisor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS work_report_appeals_decided_by_fk_idx
  ON public.work_report_appeals (decided_by) WHERE decided_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS work_report_evaluation_history_actor_id_fk_idx
  ON public.work_report_evaluation_history (actor_id) WHERE actor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS work_report_evaluation_history_appeal_id_fk_idx
  ON public.work_report_evaluation_history (appeal_id) WHERE appeal_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS work_shifts_created_by_fk_idx
  ON public.work_shifts (created_by);
CREATE INDEX IF NOT EXISTS work_shifts_updated_by_fk_idx
  ON public.work_shifts (updated_by);
CREATE INDEX IF NOT EXISTS work_task_holds_decided_by_fk_idx
  ON public.work_task_holds (decided_by) WHERE decided_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS worker_task_ratings_updated_by_fk_idx
  ON public.worker_task_ratings (updated_by);
CREATE INDEX IF NOT EXISTS worker_task_types_created_by_fk_idx
  ON public.worker_task_types (created_by) WHERE created_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS worker_task_types_updated_by_fk_idx
  ON public.worker_task_types (updated_by) WHERE updated_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS worker_work_reports_interrupts_fk_idx
  ON public.worker_work_reports (interrupts) WHERE interrupts IS NOT NULL;
CREATE INDEX IF NOT EXISTS worker_work_reports_reviewed_by_fk_idx
  ON public.worker_work_reports (reviewed_by) WHERE reviewed_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS workshop_ratings_rated_by_fk_idx
  ON public.workshop_ratings (rated_by);

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261223210000', 'foreign_key_indexes') ON CONFLICT DO NOTHING;

COMMIT;
