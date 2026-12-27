import { AS_TYPED, inBothLanguages, type ContentText } from "../translation/model";
/**
 * Technical Support rules (pure, no I/O), shared by the server code and the page.
 *
 * Roles: every account holds `support:use` (its own tickets only); only the
 * Developer holds `support:manage` (every ticket: respond, change status). Admin lost it on 2026-12-09 (user decision) and is a requester.
 * The Developer is the only support person, so tickets are not assigned:
 * every ticket is the support desk's (user decision 2026-12-09). Assignment
 * events recorded earlier still show in the timeline. The server applies these rules before every read and write; the
 * page uses them only to decide which controls to show.
 *
 * Statuses: open → in_progress → resolved → closed.
 *   - support (manage) may move a ticket to any other status;
 *   - the requester may reopen a resolved ticket, and close their own ticket;
 *   - nobody replies to a closed ticket (support reopens it first);
 *   - the first support reply to an open ticket moves it to in_progress;
 *     a requester reply to a resolved ticket reopens it.
 */

export const SUPPORT_STATUSES = ["open", "in_progress", "resolved", "closed"] as const;
export type SupportStatus = (typeof SUPPORT_STATUSES)[number];

/** Statuses that still need support's attention. */
export const ACTIVE_SUPPORT_STATUSES = ["open", "in_progress"] as const satisfies readonly SupportStatus[];

export const SUBJECT_MIN = 2;
export const SUBJECT_MAX = 200;
export const DESCRIPTION_MIN = 2;
export const DESCRIPTION_MAX = 4000;
export const REPLY_MAX = 4000;
/** Images per ticket or reply. Each one is limited to PHOTO_MAX_BYTES (5 MB). */
export const MAX_ATTACHMENTS = 4;

export type SupportError = "forbidden" | "notFound" | "invalid" | "invalidFile" | "tooLarge" | "tooManyFiles" | "conflict" | "notConfigured" | "failed";

export type SupportActor = Readonly<{ id: string; manage: boolean }>;

export type SupportPerson = Readonly<{ id: string; name: string; role: string | null }>;

export type SupportTicketSummary = Readonly<{
  id: string;
  number: number;
  subject: string;
  status: SupportStatus;
  createdBy: string;
  createdByName: string;
  createdByRole: string | null;
  assignedTo: string | null;
  assignedToName: string | null;
  createdAt: string;
  /** Latest activity (ticket created, reply, or event). */
  activityAt: string;
  unread: boolean;
}>;

export type SupportAttachment = Readonly<{ id: string; messageId: string | null; url: string | null; contentType: string }>;

export type SupportTimelineEntry = Readonly<{
  id: string;
  kind: "message" | "status" | "assignment";
  authorId: string;
  authorName: string;
  /** The author held `support:manage` when the page loaded (shown as "Support team"). */
  authorIsSupport: boolean;
  body: string | null;
  status: SupportStatus | null;
  assignedTo: string | null;
  assignedToName: string | null;
  createdAt: string;
}>;

export type SupportTicketDetail = Readonly<{
  ticket: SupportTicketSummary & Readonly<{ description: string; closedAt: string | null }>;
  timeline: SupportTimelineEntry[];
  attachments: SupportAttachment[];
}>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isTicketId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

export function isSupportStatus(value: unknown): value is SupportStatus {
  return typeof value === "string" && SUPPORT_STATUSES.some((status) => status === value);
}

function trimmedText(value: unknown, min: number, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/\r\n/g, "\n").trim();
  return text.length >= min && text.length <= max ? text : null;
}

export function parseSubject(value: unknown): string | null {
  const subject = trimmedText(value, SUBJECT_MIN, SUBJECT_MAX);
  // Single line.
  return subject === null ? null : subject.replace(/\s+/g, " ");
}

export function parseDescription(value: unknown): string | null {
  return trimmedText(value, DESCRIPTION_MIN, DESCRIPTION_MAX);
}

export function parseReply(value: unknown): string | null {
  return trimmedText(value, 1, REPLY_MAX);
}

type TicketAccess = Readonly<{ createdBy: string; status: SupportStatus }>;

export function isOwner(actor: SupportActor, ticket: Pick<TicketAccess, "createdBy">): boolean {
  return ticket.createdBy === actor.id;
}

/** Support sees every ticket; anyone else only the tickets they created. */
export function canViewTicket(actor: SupportActor, ticket: Pick<TicketAccess, "createdBy">): boolean {
  return actor.manage || isOwner(actor, ticket);
}

export function canReply(actor: SupportActor, ticket: TicketAccess): boolean {
  return canViewTicket(actor, ticket) && ticket.status !== "closed";
}

/** Whether this actor may move the ticket to `next`. */
export function canChangeStatus(actor: SupportActor, ticket: TicketAccess, next: SupportStatus): boolean {
  if (!canViewTicket(actor, ticket) || next === ticket.status) return false;
  if (actor.manage) return true;
  return (ticket.status === "resolved" && next === "open") || (ticket.status !== "closed" && next === "closed");
}

/** The statuses this actor can choose for the ticket (UI list; the server re-checks). */
export function availableStatuses(actor: SupportActor, ticket: TicketAccess): SupportStatus[] {
  return SUPPORT_STATUSES.filter((status) => canChangeStatus(actor, ticket, status));
}

/** Only requesters open tickets; the support desk handles them and never files one to itself. */
export function canCreateTicket(actor: SupportActor): boolean {
  return !actor.manage;
}

/** Status after a reply: support picks up an open ticket; the requester reopens a resolved one. */
export function statusAfterReply(actor: SupportActor, ticket: TicketAccess): SupportStatus {
  const supportReply = actor.manage && !isOwner(actor, ticket);
  if (supportReply && ticket.status === "open") return "in_progress";
  if (!supportReply && ticket.status === "resolved") return "open";
  return ticket.status;
}

/** resolved and closed carry who/when (DB constraint support_tickets_closed_pair). */
export function isFinishedStatus(status: SupportStatus): boolean {
  return status === "resolved" || status === "closed";
}

/**
 * Unread for this reader: the latest activity is someone else's and came after
 * the reader last opened the ticket. The support desk is concerned by every
 * ticket; anyone else by their own.
 */
export function isUnread(
  reader: SupportActor,
  ticket: Readonly<{ createdBy: string; activityAt: string; activityBy: string | null }>,
  lastReadAt: string | null,
): boolean {
  if (ticket.activityBy === reader.id) return false;
  if (!canViewTicket(reader, ticket)) return false;
  return lastReadAt === null || Date.parse(ticket.activityAt) > Date.parse(lastReadAt);
}

/** Case-insensitive search on subject, number ("#12" or "12"), and requester name. */
export function matchesTicketSearch(ticket: Pick<SupportTicketSummary, "subject" | "number" | "createdByName">, query: string, tx: ContentText = AS_TYPED): boolean {
  const needle = query.normalize("NFKC").toLocaleLowerCase().replace(/\s+/g, " ").trim().replace(/^#/, "");
  if (!needle) return true;
  return [inBothLanguages(ticket.subject, tx), ticket.createdByName, String(ticket.number)].some((field) => field.normalize("NFKC").toLocaleLowerCase().includes(needle));
}

export type TicketFilter = "all" | "active" | "finished";

export function matchesTicketFilter(ticket: Pick<SupportTicketSummary, "status">, filter: TicketFilter): boolean {
  switch (filter) {
    case "all": return true;
    case "active": return ticket.status === "open" || ticket.status === "in_progress";
    case "finished": return isFinishedStatus(ticket.status);
  }
}

/** Window event: tickets were just marked read, so the Support badge refreshes at once. */
export const SUPPORT_SEEN_EVENT = "suc:support-seen";
