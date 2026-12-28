import { AS_TYPED, inBothLanguages, type ContentText } from "../translation/model";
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
 * The Applications Department (2026-12-22) reaches Drivers of every branch, Admin and Follow-up only,
 * and only they reach it (migration 20261222150000). Follow-up and Workers of every branch reach each
 * other (2026-12-22, migration 20261222180000); Follow-up still does not reach Drivers or Car Wash.
 */
export const COMMUNICATION_CONTACT_ROLES = ["admin", "followup", "supervisor", "worker", "driver", "carwash", "applications", "developer"] as const satisfies readonly SystemRoleKey[];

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
  /** Address of the profile picture; null = none. */
  avatarUrl: string | null;
  role: CommunicationContactRole;
  /** The contact's branch (none for Admin-level roles). Null on a single-contact refresh: the list keeps the known one. */
  branchId: string | null;
  branchName: string | null;
  lastMessage: string | null;
  lastMessageAt: string | null;
  lastMessageMine: boolean;
  /** The latest message's attachment, if any (its text may then be empty). */
  lastMessageKind: AttachmentKind | null;
  /** Messages from this contact the reader has not opened yet. */
  unreadCount: number;
  /** The latest message was deleted by an Admin (migration 20261223100000). */
  lastMessageDeleted: boolean;
  /** In the reader's own archive (WhatsApp style): listed under Archived, still notifies and counts. */
  archived: boolean;
}>;

/** What a group's system line records (migration 20261222210000). */
export const GROUP_EVENTS = ["created", "joined", "added", "removed", "left", "auto_removed", "renamed", "archived"] as const;
export type GroupEvent = (typeof GROUP_EVENTS)[number];
export function isGroupEvent(value: unknown): value is GroupEvent {
  return typeof value === "string" && GROUP_EVENTS.some((event) => event === value);
}
/** Most members one group may have (database rule). */
export const GROUP_MAX_MEMBERS = 100;
export const GROUP_NAME_MAX_LENGTH = 80;

/**
 * A group chat (Admin-made, of anyone in any branch since 2026-12-23; `branchId` is then null). `isMember` false: an Admin who has not joined it, shown
 * without any content. `closed`: closed by an Admin (read-only for everyone, listed under Archived).
 */
export type CommunicationGroup = Readonly<{
  id: string;
  name: string;
  branchId: string | null;
  branchName: string | null;
  memberCount: number;
  isMember: boolean;
  closed: boolean;
  archived: boolean;
  createdAt: string;
  lastMessage: string | null;
  lastMessageAt: string | null;
  lastMessageSenderId: string | null;
  lastMessageKind: AttachmentKind | null;
  lastMessageEvent: GroupEvent | null;
  lastMessageDeleted: boolean;
  unreadCount: number;
}>;

export type GroupMember = Readonly<{ id: string; name: string | null; username: string | null; role: string | null; branchName: string | null; joinedAt: string }>;
/** An account an Admin may add to a group (any role but the Developer, any branch: user decision 2026-12-23; the database checks again). */
export type GroupCandidate = Readonly<{ id: string; name: string | null; username: string | null; role: string | null; branchId: string | null; branchName: string | null }>;

/** Which conversation: a direct one (with a contact) or a group. Ids never clash (both are UUIDs of different tables). */
export type ChatRef = Readonly<{ kind: "direct" | "group"; id: string }>;

/** A chat the reader pinned to the top of their own list (2026-12-22): the contact's or the group's id. */
export type ChatPin = Readonly<{ chatId: string; pinnedAt: string }>;

/** Pinned chats first (the latest pinned on top), then the rest in their order. */
export function pinnedFirst<T>(items: readonly T[], idOf: (item: T) => string, pins: ReadonlyMap<string, string>): T[] {
  const pinned = items.filter((item) => pins.has(idOf(item)))
    .sort((a, b) => Date.parse(pins.get(idOf(b)) ?? "") - Date.parse(pins.get(idOf(a)) ?? ""));
  return [...pinned, ...items.filter((item) => !pins.has(idOf(item)))];
}

/** People without a conversation sent with the page; the rest are read when they are asked for. */
export const DIRECTORY_FIRST_SIZE = 20;

/** What the list's filters and count need about everyone in reach, while only part of the people were sent. */
export type ContactDirectory = Readonly<{ total: number; roles: CommunicationContactRole[]; branches: { id: string; name: string }[]; unbranched: boolean }>;

/**
 * The part of the list a page opens with (2026-12-23): everyone the reader has a conversation with, the people in
 * `keep`, and the first `size` others, in the list's order. `directory` null: that is everyone.
 */
export function openingContacts(contacts: readonly CommunicationContact[], keep: ReadonlySet<string>, size = DIRECTORY_FIRST_SIZE): { contacts: CommunicationContact[]; directory: ContactDirectory | null } {
  let others = 0;
  const first = contacts.filter((contact) => contact.lastMessageAt !== null || keep.has(contact.id) || others++ < size);
  if (first.length === contacts.length) return { contacts: first, directory: null };
  const branches = new Map<string, string>();
  for (const contact of contacts) if (contact.branchId && contact.branchName) branches.set(contact.branchId, contact.branchName);
  return {
    contacts: first,
    directory: {
      total: contacts.length,
      roles: [...new Set(contacts.map((contact) => contact.role))],
      branches: [...branches].map(([id, name]) => ({ id, name })),
      unbranched: contacts.some((contact) => contact.branchId === null),
    },
  };
}

/** The message another one answers, as shown above it. `body` is its first 200 characters. */
export type QuotedMessage = Readonly<{ id: string; senderId: string; body: string; kind: AttachmentKind | null }>;

export type CommunicationMessage = Readonly<{
  id: string;
  senderId: string;
  /** May be empty when the message has an attachment. */
  body: string;
  createdAt: string;
  attachment: Readonly<{ kind: AttachmentKind; url: string | null }> | null;
  /** Forwarded from another conversation. */
  forwarded: boolean;
  /** Sent by the reader and already opened by the contact. */
  read: boolean;
  replyTo: QuotedMessage | null;
  /** Changed by an Admin after it was sent. */
  edited: boolean;
  /** Deleted by an Admin: text and file are gone (the record stays, audited). */
  deleted: boolean;
  /** Groups: a system line (member added, left, …) instead of a message; `eventTarget` the person concerned. */
  event: GroupEvent | null;
  eventTarget: string | null;
}>;

/** How many conversations one message can be forwarded to at once (as in WhatsApp). */
export const FORWARD_MAX_CONTACTS = 5;

export type CommunicationError = "forbidden" | "invalid" | "tooLarge" | "messagesClosed" | "failed";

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
  // Applications Department (2026-12-22): Drivers (every branch), Admin, and Follow-up.
  if (a === "applications" || b === "applications") {
    const other = a === "applications" ? b : a;
    return other === "driver" || other === "admin" || other === "followup";
  }

  const inFieldReach = ["worker", "driver", "carwash"].includes(a) || ["worker", "driver", "carwash"].includes(b);
  if (inFieldReach) {
    if (a === "admin" || b === "admin") return true;
    // Follow-up ↔ Worker, every branch (user decision 2026-12-22, migration 20261222180000).
    if ((a === "followup" && b === "worker") || (a === "worker" && b === "followup")) return true;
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

/** Line breaks are kept, as single "\n" (multipart forms send "\r\n"); the ends are trimmed. */
function normalizeLines(value: string): string {
  return value.replace(/\r\n?/g, "\n").trim();
}

/** The contacts to forward to, without repeats, or null when the list is empty, too long, or not contact ids. */
export function parseForwardTargets(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > FORWARD_MAX_CONTACTS || !value.every(isContactId)) return null;
  const targets = [...new Set(value.map((id) => id.toLowerCase()))];
  return targets.length > 0 ? targets : null;
}

/** Trimmed message text, or null when it is empty or too long. */
export function parseMessageBody(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const body = normalizeLines(value);
  return body.length >= 1 && body.length <= MESSAGE_MAX_LENGTH ? body : null;
}

/** Trimmed caption of an attachment message (may be empty), or null when too long. */
export function parseCaption(value: unknown): string | null {
  if (value === null || value === undefined) return "";
  if (typeof value !== "string") return null;
  const body = normalizeLines(value);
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

/** `names`: groups only, the people the messages name (senders, system lines), by id. */
export type ThreadResult = Readonly<{ ok: true; messages: CommunicationMessage[]; names?: Readonly<Record<string, string>> } | { ok: false; error: CommunicationError }>;
/**
 * `update` null: the changes cannot be told apart, read the whole thread. `contactReadAt`: the reader's messages
 * up to then are read (in a group: by every current member).
 */
export type ThreadUpdate = Readonly<{ ok: true; update: Readonly<{ messages: CommunicationMessage[]; contactReadAt: string | null; names?: Readonly<Record<string, string>> }> | null } | { ok: false; error: CommunicationError }>;
export type SendResult = Readonly<{ ok: true; message: CommunicationMessage } | { ok: false; error: CommunicationError }>;

const byTime = (a: CommunicationMessage, b: CommunicationMessage) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const sameMessage = (a: CommunicationMessage, b: CommunicationMessage) => a.body === b.body && a.edited === b.edited && a.deleted === b.deleted && a.read === b.read;

/**
 * The thread with newly arrived messages added in order, and messages edited or deleted since replaced (keeping
 * a file link already in use unless the file was deleted); the same array when nothing changes.
 */
export function addMessages(current: CommunicationMessage[], arrived: readonly CommunicationMessage[]): CommunicationMessage[] {
  const byId = new Map(arrived.map((message) => [message.id, message]));
  let changed = false;
  const kept = current.map((message) => {
    const next = byId.get(message.id);
    if (!next) return message;
    byId.delete(message.id);
    if (sameMessage(message, next)) return message;
    changed = true;
    return { ...next, attachment: next.deleted ? null : message.attachment?.url ? message.attachment : next.attachment, read: message.read || next.read };
  });
  const added = [...byId.values()];
  if (added.length === 0) return changed ? kept : current;
  return [...kept, ...added].sort(byTime);
}

/** Quotes of messages deleted meanwhile lose their text too. */
export function hideDeletedQuotes(current: CommunicationMessage[]): CommunicationMessage[] {
  const deleted = new Set(current.filter((message) => message.deleted).map((message) => message.id));
  if (deleted.size === 0 || !current.some((message) => message.replyTo && deleted.has(message.replyTo.id) && (message.replyTo.body || message.replyTo.kind))) return current;
  return current.map((message) => (message.replyTo && deleted.has(message.replyTo.id) ? { ...message, replyTo: { ...message.replyTo, body: "", kind: null } } : message));
}

/** Matches a group by its name or branch. */
export function matchesGroupSearch(group: Pick<CommunicationGroup, "name" | "branchName">, query: string, tx: ContentText = AS_TYPED): boolean {
  const needle = normalizeSearch(query);
  return !needle || [group.name, group.branchName].some((field) => field !== null && normalizeSearch(inBothLanguages(field, tx)).includes(needle));
}

/** A group's name, trimmed, or null when empty or too long. */
export function parseGroupName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.replace(/\s+/g, " ").trim();
  return name.length >= 1 && name.length <= GROUP_NAME_MAX_LENGTH ? name : null;
}

/** The thread with the reader's messages up to `readAt` marked as read by the contact; the same array when none changes. */
export function markReadUpTo(current: CommunicationMessage[], readerId: string, readAt: string | null): CommunicationMessage[] {
  const until = readAt ? Date.parse(readAt) : Number.NaN;
  const reads = (message: CommunicationMessage) => !message.read && message.senderId === readerId && Date.parse(message.createdAt) <= until;
  return current.some(reads) ? current.map((message) => (reads(message) ? { ...message, read: true } : message)) : current;
}
