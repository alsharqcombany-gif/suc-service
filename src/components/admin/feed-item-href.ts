import { parseFeedId, type FeedItem } from "../../features/notifications/model";

/** Section whose pages a feed item opens: the reader's own role pages. */
export type FeedLinkSection = "admin" | "followup" | "applications" | "supervisor" | "field";

/**
 * Where a feed item opens, shared by the notifications page, the header inbox, and the pop-ups; null when it
 * has no page of its own. Every item opens the exact record it is about, never a general list (user request
 * 2026-12-17, system-wide):
 * - A message opens its conversation; a support ticket that ticket.
 * - A maintenance card (delay, extension request, direct notification) opens that card: Follow-up and the Admin
 *   read-only (`/cards/{id}`), the Supervisor their own card.
 * - A trip (trip start, road incident) opens the traveler's tracking page for those who track (Admin, Follow-up,
 *   Applications):
 *   live while under way, the trip in their movement history once ended. The traveler opens their own Trips page,
 *   where their trip under way is.
 * - A bank account entry (2026-12-22) opens that entry: the supervisor's own account page, the Admin's
 *   supervisor accounts tab of the Vault.
 * - An assigned task opens that task, highlighted where it is listed (`?task=`): the assignee's dashboard; for the
 *   Admin who assigned it, the branch page; a driver task set from a card, that card for its supervisor.
 */
export function feedItemHref(item: FeedItem, linkSection: FeedLinkSection): string | null {
  switch (item.source) {
    case "message":
      return `/communications?contact=${encodeURIComponent(item.contactId)}`;
    case "ticket":
      return `/support?ticket=${encodeURIComponent(item.ticketId)}`;
    case "direct":
      // An Admin's announcement (2026-12-27) is read where it is listed.
      if (item.category === "announcement") return null;
      if (item.entityType === "assigned_task" && item.entityId) return taskHref(item.entityId);
      if (item.entityType === "wallet_entry" && item.entityId) return walletEntryHref(item.entityId, linkSection);
      // A fault report (2026-12-22) opens on the Supervisor's maintenance cards page.
      if (item.entityType === "vehicle_fault" && item.entityId) return linkSection === "supervisor" ? `/maintenance-cards?fault=${encodeURIComponent(item.entityId)}` : null;
      // A periodic service reminder (2026-12-29) opens that vehicle in the Supervisor's periodic service list.
      if (item.entityType === "vehicle" && item.title.startsWith("service:") && item.entityId) return linkSection === "supervisor" ? `/maintenance-cards?service=${encodeURIComponent(item.entityId)}` : null;
      if (item.entityType === "inventory_item") return linkSection === "supervisor" ? "/inventory" : null;
      // Someone asks for a password recovery code (2026-12-27; "confirm" until then): the request.
      if (item.title === "recovery:request" || item.title === "recovery:confirm") return linkSection === "admin" ? recoveryHref(item.body) : null;
      if (item.category === "tasks") return "/";
      return item.entityType === "maintenance_card" && item.entityId ? cardHref(item.entityId, linkSection) : null;
    case "support": {
      const ref = parseFeedId(item.id);
      return ref && ref.source === "support" ? `/support?ticket=${encodeURIComponent(ref.id)}` : null;
    }
    case "delay":
      if (item.kind === "road") return tracks(linkSection) && item.responsibleId ? tripHref(item.responsibleId, null, false) : "/trips";
      return item.cardId ? cardHref(item.cardId, linkSection) : null;
    case "trip":
      return tracks(linkSection) && item.driverId ? tripHref(item.driverId, item.tripId, item.ended === true) : "/trips";
    case "extension":
      return cardHref(item.cardId, linkSection);
    case "hold":
      // The request on the decider's dashboard; the decision on the person's task (own, or assigned since 2026-12-22).
      if (!item.mine) return `/?hold=${encodeURIComponent(item.holdId)}`;
      return item.assignedTaskId ? taskHref(item.assignedTaskId) : item.reportId ? `/?work=${encodeURIComponent(item.reportId)}` : null;
    case "appeal":
      // The open request on the Admin's Re-evaluation requests page; the decision on the Worker's task.
      return item.mine ? `/?work=${encodeURIComponent(item.reportId)}` : `/excellence?tab=requests&appeal=${encodeURIComponent(item.appealId)}`;
    case "task":
      if (item.mine) return taskHref(item.taskId);
      if (linkSection === "admin") return `/branches?branch=${encodeURIComponent(item.branchId)}&task=${encodeURIComponent(item.taskId)}`;
      if (item.cardId && linkSection === "supervisor") return `${cardHref(item.cardId, linkSection)}?task=${encodeURIComponent(item.taskId)}`;
      return taskHref(item.taskId);
  }
  return null;
}

/** Admin, Follow-up and the Applications Department open a traveler's tracking page (`tracking:manage`; each sees only its own travelers). */
const tracks = (linkSection: FeedLinkSection) => linkSection === "admin" || linkSection === "followup" || linkSection === "applications";

/** One traveler's tracking: live, or one ended trip in their movement history. */
export function tripHref(userId: string, tripId: string | null, ended: boolean): string {
  const base = `/trips/${encodeURIComponent(userId)}`;
  return ended && tripId ? `${base}/history?trip=${encodeURIComponent(tripId)}` : base;
}

/** A password recovery request on the account requests; the notification holds its id. */
function recoveryHref(body: string | null): string {
  let id: unknown = null;
  try { id = body ? (JSON.parse(body) as { id?: unknown }).id : null; } catch { /* the list, without the request */ }
  return `/notifications?tab=accounts${typeof id === "string" ? `&recovery=${encodeURIComponent(id)}` : ""}`;
}

/** A supervisor bank account entry, highlighted where it is listed. */
export function walletEntryHref(entryId: string, linkSection: FeedLinkSection): string | null {
  if (linkSection === "supervisor") return `/bank-account?entry=${encodeURIComponent(entryId)}`;
  if (linkSection === "admin") return `/vault?tab=accounts&entry=${encodeURIComponent(entryId)}`;
  return null;
}

/** An assigned task on its assignee's dashboard, scrolled to and highlighted. */
export function taskHref(taskId: string): string {
  return `/?task=${encodeURIComponent(taskId)}`;
}

function cardHref(cardId: string, linkSection: FeedLinkSection): string | null {
  if (linkSection === "admin" || linkSection === "followup") return `/cards/${encodeURIComponent(cardId)}`;
  if (linkSection === "supervisor") return `/maintenance-cards/${encodeURIComponent(cardId)}`;
  return null;
}

/** A message or a support ticket is marked read where it opens; anything else is marked read on opening. */
export function marksReadOnOpen(item: FeedItem): boolean {
  return item.source !== "message" && item.source !== "ticket";
}
