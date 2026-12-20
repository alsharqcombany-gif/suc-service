import { isSakakaBranchName, isSystemRoleKey, type SystemRoleKey } from "../../lib/roles";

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
 * joined; Car Wash 2026-12-19, migration 20261219140000). Which of them a caller
 * actually reaches is decided by the database (admin_communication_pair_allowed,
 * latest in 20261220230000_carwash_worker_communications.sql): Worker and Driver reach
 * same-branch Workers, Drivers and Supervisor plus Admin; Car Wash reaches
 * Sakaka Car Wash accounts and Workers plus Admin; the Developer and Admins reach each other,
 * and no other role reaches the Developer.
 */
export const COMMUNICATION_CONTACT_ROLES = ["admin", "followup", "supervisor", "worker", "driver", "carwash", "developer"] as const satisfies readonly SystemRoleKey[];

export type CommunicationContactRole = (typeof COMMUNICATION_CONTACT_ROLES)[number];

export const MESSAGE_MAX_LENGTH = 4000;

/** A message may carry one image or one voice recording (migration 20261217140000). */
export type AttachmentKind = "image" | "voice";
/** Same limit as the bucket `communication-attachments` and the worker voice notes. */
export const ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024;
/** Longest voice recording the composer takes. */
export const VOICE_MESSAGE_MAX_SECONDS = 180;

export function isAttachmentKind(value: unknown): value is AttachmentKind {
  return value === "image" || value === "voice";
}

export type CommunicationContact = Readonly<{
  id: string;
  name: string | null;
  username: string | null;
  role: CommunicationContactRole;
  lastMessage: string | null;
  lastMessageAt: string | null;
  lastMessageMine: boolean;
  /** The latest message's attachment, if any (its text may then be empty). */
  lastMessageKind: AttachmentKind | null;
}>;

export type CommunicationMessage = Readonly<{
  id: string;
  senderId: string;
  /** May be empty when the message has an attachment. */
  body: string;
  createdAt: string;
  attachment: Readonly<{ kind: AttachmentKind; url: string | null }> | null;
}>;

export type CommunicationError = "forbidden" | "invalid" | "tooLarge" | "failed";

export function isCommunicationContactRole(value: unknown): value is CommunicationContactRole {
  return typeof value === "string" && isSystemRoleKey(value) && COMMUNICATION_CONTACT_ROLES.some((role) => role === value);
}

/** Pure mirror of the database reach rule, for regression tests; Postgres remains authoritative. */
export function communicationPairAllowed(
  caller: Readonly<{ role: CommunicationContactRole; branchId: string | null; branchName: string | null }>,
  contact: Readonly<{ role: CommunicationContactRole; branchId: string | null; branchName: string | null }>,
): boolean {
  const { role: a } = caller;
  const { role: b } = contact;
  if (a === "developer" || b === "developer") return a === "admin" || b === "admin";

  const inFieldReach = ["worker", "driver", "carwash"].includes(a) || ["worker", "driver", "carwash"].includes(b);
  if (inFieldReach) {
    if (a === "admin" || b === "admin") return true;
    if ((a === "carwash" && (b === "carwash" || b === "worker")) || (b === "carwash" && a === "worker")) {
      return isSakakaBranchName(caller.branchName) && isSakakaBranchName(contact.branchName);
    }
    if (a === "carwash" || b === "carwash") return false;
    const fieldRoles = ["worker", "driver", "supervisor"];
    if (fieldRoles.includes(a) && fieldRoles.includes(b)) {
      return caller.branchId !== null && caller.branchId === contact.branchId;
    }
    return false;
  }

  if (a === "supervisor" && b === "supervisor") {
    return caller.branchId !== null && caller.branchId === contact.branchId;
  }
  return true;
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

/** Trimmed caption of an attachment message (may be empty), or null when too long. */
export function parseCaption(value: unknown): string | null {
  if (value === null || value === undefined) return "";
  if (typeof value !== "string") return null;
  const body = value.trim();
  return body.length <= MESSAGE_MAX_LENGTH ? body : null;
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
