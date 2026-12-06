"use server";

import { authorize } from "@/features/auth/session";
import { isSupportStatus, isTicketId, type SupportError, type SupportTicketDetail } from "./model";
import {
  loadSupportWorkspace,
  loadTicketDetail,
  loadUnreadTickets,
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
  const auth = await authorize("support:use");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    return { ok: true, data: await loadSupportWorkspace(supportActorOf(auth.user)) };
  } catch (error) {
    reportSupportError("list", error);
    return { ok: false, error: supportErrorFrom(error) };
  }
}

export async function fetchSupportTicket(ticketId: unknown): Promise<SupportDetailResult> {
  const auth = await authorize("support:use");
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

/** Status change (support, or the requester within their limits) and/or assignment (support only). */
export async function changeSupportTicket(ticketId: unknown, change: unknown): Promise<SupportDetailResult> {
  const auth = await authorize("support:use");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  if (!isTicketId(ticketId) || !change || typeof change !== "object") return { ok: false, error: "invalid" };
  const raw = change as Record<string, unknown>;
  const parsed: { status?: TicketChange["status"]; assignedTo?: string | null } = {};
  if ("status" in raw) {
    if (!isSupportStatus(raw.status)) return { ok: false, error: "invalid" };
    parsed.status = raw.status;
  }
  if ("assignedTo" in raw) {
    if (raw.assignedTo !== null && !isTicketId(raw.assignedTo)) return { ok: false, error: "invalid" };
    parsed.assignedTo = raw.assignedTo as string | null;
  }
  if (parsed.status === undefined && parsed.assignedTo === undefined) return { ok: false, error: "invalid" };
  try {
    return await updateTicket(supportActorOf(auth.user), ticketId, parsed);
  } catch (error) {
    reportSupportError("update", error);
    return { ok: false, error: supportErrorFrom(error) };
  }
}

/** Number of tickets with activity the caller has not seen (sidebar badge). Never throws. */
export async function fetchSupportUnreadCount(): Promise<number | null> {
  const auth = await authorize("support:use");
  if (!auth.ok) return null;
  try {
    return (await loadUnreadTickets(supportActorOf(auth.user))).length;
  } catch (error) {
    reportSupportError("unread", error);
    return null;
  }
}
