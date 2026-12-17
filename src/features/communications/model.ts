import { isSystemRoleKey, type SystemRoleKey } from "../../lib/roles";

/**
 * Communications rules shared by the server code and the page.
 *
 * The database enforces the same rules in
 * supabase/migrations/20261206090000_admin_communications.sql (and the later
 * communication migrations); this layer
 * repeats them so the app never shows or accepts an ineligible contact.
 */

/**
 * Roles that may be contacted: every role since 2026-12-17 (Worker and Driver
 * joined). Which of them a caller actually reaches (same branch for field
 * staff) is decided by the database, see 20261217130000_field_communications.sql.
 */
export const COMMUNICATION_CONTACT_ROLES = ["admin", "followup", "supervisor", "worker", "driver", "developer"] as const satisfies readonly SystemRoleKey[];

export type CommunicationContactRole = (typeof COMMUNICATION_CONTACT_ROLES)[number];

export const MESSAGE_MAX_LENGTH = 4000;

export type CommunicationContact = Readonly<{
  id: string;
  name: string | null;
  username: string | null;
  role: CommunicationContactRole;
  lastMessage: string | null;
  lastMessageAt: string | null;
  lastMessageMine: boolean;
}>;

export type CommunicationMessage = Readonly<{
  id: string;
  senderId: string;
  body: string;
  createdAt: string;
}>;

export type CommunicationError = "forbidden" | "invalid" | "failed";

export function isCommunicationContactRole(value: unknown): value is CommunicationContactRole {
  return typeof value === "string" && isSystemRoleKey(value) && COMMUNICATION_CONTACT_ROLES.some((role) => role === value);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isContactId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

/** Trimmed message text, or null when it is empty or too long. */
export function parseMessageBody(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const body = value.trim();
  return body.length >= 1 && body.length <= MESSAGE_MAX_LENGTH ? body : null;
}

function normalizeSearch(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase().replace(/\s+/g, " ").trim();
}

/** Case-insensitive match on name, username, or the (localized) role label. */
export function matchesContactSearch(contact: Pick<CommunicationContact, "name" | "username">, roleLabel: string, query: string): boolean {
  const needle = normalizeSearch(query);
  if (!needle) return true;
  return [contact.name, contact.username, roleLabel].some((field) => field !== null && normalizeSearch(field).includes(needle));
}

/** Keeps only eligible contacts (defense in depth over the database filter). */
export function eligibleContacts<T extends { role: unknown }>(rows: readonly T[]): (T & { role: CommunicationContactRole })[] {
  return rows.filter((row): row is T & { role: CommunicationContactRole } => isCommunicationContactRole(row.role));
}
