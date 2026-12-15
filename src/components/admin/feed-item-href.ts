import { parseFeedId, type FeedItem } from "../../features/notifications/model";

/** Section whose pages a feed item opens: the reader's own role pages. */
export type FeedLinkSection = "admin" | "followup" | "supervisor" | "field";

/**
 * Where a feed item opens, shared by the notifications page and the header
 * pop-ups; null when it has no page of its own.
 * - A message opens its conversation; a support ticket the Technical Support page.
 * - An assigned task (direct notification) opens the assignee's dashboard, where its Start / Complete buttons are.
 * - A direct notification about a maintenance card (new, held, closed, update requested) opens that card like a delay does.
 * - A maintenance delay or an extension request opens its card: Follow-up read-only, the Supervisor their own card;
 *   the Admin opens the dashboard, whose delay and extension panels list them. A road incident opens Trips.
 * - The Admin who assigned a task sees it on the branch page; anyone else on their dashboard.
 */
export function feedItemHref(item: FeedItem, linkSection: FeedLinkSection): string | null {
  switch (item.source) {
    case "message":
      return `/communications?contact=${encodeURIComponent(item.contactId)}`;
    case "ticket":
      return `/support?ticket=${encodeURIComponent(item.ticketId)}`;
    case "direct":
      if (item.category === "tasks" || item.entityType === "assigned_task") return "/";
      return item.entityType === "maintenance_card" && item.entityId ? cardHref(item.entityId, linkSection) : null;
    case "support": {
      const ref = parseFeedId(item.id);
      return ref && ref.source === "support" ? `/support?ticket=${encodeURIComponent(ref.id)}` : null;
    }
    case "delay":
      if (item.kind === "road") return "/trips";
      return item.cardId ? cardHref(item.cardId, linkSection) : null;
    case "extension":
      return cardHref(item.cardId, linkSection);
    case "task":
      // The branch page lives at `/branches?branch=` (there is no `/branches/{id}` route).
      return !item.mine && linkSection === "admin" ? `/branches?branch=${encodeURIComponent(item.branchId)}` : "/";
  }
  return null;
}

function cardHref(cardId: string, linkSection: FeedLinkSection): string | null {
  if (linkSection === "admin") return "/";
  if (linkSection === "followup") return `/cards/${encodeURIComponent(cardId)}`;
  if (linkSection === "supervisor") return `/maintenance-cards/${encodeURIComponent(cardId)}`;
  return null;
}

/** A message or a support ticket is marked read where it opens; anything else is marked read on opening. */
export function marksReadOnOpen(item: FeedItem): boolean {
  return item.source !== "message" && item.source !== "ticket";
}
