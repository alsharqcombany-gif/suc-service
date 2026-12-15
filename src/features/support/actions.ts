"use server";

import { authorize } from "@/features/auth/session";
import { isSupportStatus, isTicketId, type SupportError, type SupportTicketDetail } from "./model";
import {
  loadSupportWorkspace,
  loadTicketDetail,
  loadUnreadTickets,
  markTicketsSeen,
  reportSupportError,
  supportActorOf,
  supportErrorFrom,
  updateTicket,
  type SupportWorkspaceData,
  type TicketChange,
} from "./server";

/**
 * Technical Support Server Actions. Each one authorizes `support:use` itself;
 * the data layer then scopes every read and write to the caller's own tickets
 * unless the caller holds `support:manage`. Creating a ticket and replying
 * (which carry images) are Route Handlers under /api/support.
 */

export type SupportListResult = { ok: true; data: SupportWorkspaceData } | { ok: false; error: SupportError };
export type SupportDetailResult = { ok: true; detail: SupportTicketDetail } | { ok: false; error: SupportError };

export async function fetchSupportTickets(): Promise<SupportListResult> {
  const auth = await authorize("support:use", { readOnly: true });
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    return { ok: true, data: await loadSupportWorkspace(supportActorOf(auth.user)) };
  } catch (error) {
    reportSupportError("list", error);
    return { ok: false, error: supportErrorFrom(error) };
  }
}

export async function fetchSupportTicket(ticketId: unknown): Promise<SupportDetailResult> {
  // Read-only while viewing another account: the read mark is skipped then (see markRead).
  const auth = await authorize("support:use", { readOnly: true });
  if (!auth.ok) return { ok: false, error: "forbidden" };
  if (!isTicketId(ticketId)) return { ok: false, error: "notFound" };
  try {
    const detail = await loadTicketDetail(supportActorOf(auth.user), ticketId);
    return detail ? { ok: true, detail } : { ok: false, error: "notFound" };
  } catch (error) {
    reportSupportError("detail", error);
    return { ok: false, error: supportErrorFrom(error) };
  }
}

/** Status change (support, or the requester within their limits). Tickets are not assigned. */
export async function changeSupportTicket(ticketId: unknown, change: unknown): Promise<SupportDetailResult> {
  const auth = await authorize("support:use");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  if (!isTicketId(ticketId) || !change || typeof change !== "object") return { ok: false, error: "invalid" };
  const raw = change as Record<string, unknown>;
  // Only a status: tickets are not assigned (one support person), so any other field is refused.
  if (Object.keys(raw).some((key) => key !== "status") || !isSupportStatus(raw.status)) return { ok: false, error: "invalid" };
  const parsed: TicketChange = { status: raw.status };
  try {
    return await updateTicket(supportActorOf(auth.user), ticketId, parsed);
  } catch (error) {
    reportSupportError("update", error);
    return { ok: false, error: supportErrorFrom(error) };
  }
}

/** Number of tickets with activity the caller has not seen (sidebar badge). Never throws. */
export async function fetchSupportUnreadCount(): Promise<number | null> {
  const auth = await authorize("support:use", { readOnly: true });
  if (!auth.ok) return null;
  try {
    return (await loadUnreadTickets(supportActorOf(auth.user))).length;
  } catch (error) {
    reportSupportError("unread", error);
    return null;
  }
}

/**
 * Opening the Technical Support page marks the tickets it shows read and so
 * clears the Support badge (v3 brief §6). Refused while viewing another account.
 */
export async function markSupportTicketsSeen(ticketIds: unknown): Promise<{ ok: true; marked: number } | { ok: false; error: SupportError }> {
  if (!Array.isArray(ticketIds) || ticketIds.length > 200 || !ticketIds.every(isTicketId)) return { ok: false, error: "invalid" };
  const auth = await authorize("support:use");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    return { ok: true, marked: await markTicketsSeen(supportActorOf(auth.user), ticketIds) };
  } catch (error) {
    reportSupportError("markSeen", error);
    return { ok: false, error: supportErrorFrom(error) };
  }
}
