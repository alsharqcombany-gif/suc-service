/**
 * The Developer's "Data tables" page (user request 2026-12-28): every table of the database, by subject, and its rows.
 * Reading only. What must not be seen (passwords, codes, the text of chats) is held back by the database itself
 * (`developer_table_page`), so it never reaches the app.
 *
 * A new table shows by itself; add it to a group here and name it in `i18n/messages/tables`.
 */

export const TABLE_GROUPS = {
  people: ["account_status", "account_status_events", "registration_requests", "registration_handoffs", "password_recovery_requests", "password_recovery_codes", "terms_versions", "terms_acceptances", "terms_enforcement", "work_shifts", "person_shifts", "personal_notes", "saved_items"],
  fleet: ["branches", "vehicles", "vehicle_supervisor_assignments", "maintenance_centers", "workshop_ratings"],
  maintenance: ["maintenance_cards", "maintenance_card_events", "maintenance_tasks", "maintenance_photos", "maintenance_fault_types", "card_extension_requests", "vehicle_fault_reports", "vehicle_fault_photos", "vehicle_fault_categories", "delays", "delay_events", "delay_settings", "vehicle_services", "vehicle_service_settings", "inventory_items", "inventory_movements"],
  trips: ["trips", "trip_notes", "tracking_state", "tracking_events", "location_reports"],
  work: ["assigned_tasks", "assigned_task_offers", "worker_work_reports", "worker_work_photos", "work_task_holds", "worker_task_types", "worker_task_ratings"],
  evaluation: ["branch_evaluations", "evaluation_ranking_changes", "work_report_appeals", "work_report_evaluation_history", "appeal_settings"],
  money: ["vault_transactions", "supervisor_wallet_entries", "supervisor_bank_links", "supervisor_bank_messages", "report_downloads"],
  messages: ["conversations", "conversation_participants", "messages", "message_revisions", "support_tickets", "support_ticket_messages", "support_ticket_attachments", "support_ticket_reads", "notifications", "notification_reads", "notification_item_reads", "notification_item_acks", "notification_counter_marks"],
  system: ["audit_events", "system_events", "system_watch", "system_controls", "system_metric_snapshots", "maintenance_job_runs", "retention_settings", "file_deletions", "purged_images", "offline_operations", "registration_rate_limits", "translation_settings", "translation_sources", "translation_texts", "translations", "translation_usage"],
} as const;

export type TableGroupKey = keyof typeof TABLE_GROUPS;
export type KnownTable = (typeof TABLE_GROUPS)[TableGroupKey][number];
export const TABLE_GROUP_KEYS = Object.keys(TABLE_GROUPS) as TableGroupKey[];

/** Rows on one page of a table. */
export const TABLE_PAGE_SIZE = 25;

export type TableSummary = Readonly<{ name: string; rows: number; exact: boolean; bytes: number }>;
export type TableColumn = Readonly<{
  name: string;
  type: string;
  key: boolean;
  required: boolean;
  /** Held back by the database: a password or code, or private words. */
  hidden: "secret" | "private" | null;
  references: Readonly<{ schema: string; table: string; column: string }> | null;
}>;
/** Values in the order of the columns; `labels`: the name of the row a value points to. */
export type TableRow = Readonly<{ values: readonly (string | null)[]; labels: readonly (string | null)[] }>;
export type TablePage = Readonly<{ table: string; columns: readonly TableColumn[]; sort: string | null; total: number; exact: boolean; rows: readonly TableRow[] }>;

const NAME = /^[a-z_][a-z0-9_]{0,62}$/;
export const isTableName = (value: string): boolean => NAME.test(value);

/** Every table under its subject; one without a group yet comes last. */
export function groupTables(tables: readonly TableSummary[]): { group: TableGroupKey | "other"; tables: TableSummary[] }[] {
  const byName = new Map(tables.map((table) => [table.name, table]));
  const groups: { group: TableGroupKey | "other"; tables: TableSummary[] }[] = TABLE_GROUP_KEYS.map((group) => ({
    group,
    tables: TABLE_GROUPS[group].flatMap((name) => {
      const table = byName.get(name);
      byName.delete(name);
      return table ? [table] : [];
    }),
  }));
  groups.push({ group: "other", tables: [...byName.values()] });
  return groups.filter(({ tables: found }) => found.length > 0);
}

/** The address of one record: its key as the query. Null when the key itself is held back, or there is none. */
export function recordHref(table: string, columns: readonly TableColumn[], row: TableRow): string | null {
  const query = new URLSearchParams();
  for (const [index, column] of columns.entries()) {
    if (!column.key) continue;
    const value = row.values[index];
    if (column.hidden || value === null || value === undefined) return null;
    query.set(column.name, value);
  }
  const text = query.toString();
  return text ? `/tables/${table}/record?${text}` : null;
}

/** The address of the record a value points to; null for an account (it has no table of its own here) or no value. */
export function referenceHref(column: TableColumn, value: string | null): string | null {
  if (!column.references || column.references.schema !== "public" || !value) return null;
  return `/tables/${column.references.table}/record?${new URLSearchParams({ [column.references.column]: value })}`;
}

/** Accounts named anywhere in these rows. */
export function accountIds(page: TablePage): string[] {
  const ids = new Set<string>();
  for (const [index, column] of page.columns.entries()) {
    if (!isAccount(column)) continue;
    for (const row of page.rows) if (row.values[index]) ids.add(row.values[index]);
  }
  return [...ids];
}

export const isAccount = (column: TableColumn): boolean => column.references?.schema === "auth" && column.references.table === "users";

/** A page number from the address. */
export function pageFrom(value: string | undefined): number {
  return value && /^[1-9]\d{0,6}$/.test(value) ? Number(value) : 1;
}
