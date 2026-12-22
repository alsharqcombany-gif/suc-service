"use server";

import { revalidatePath } from "next/cache";
import { authorize } from "@/features/auth/session";
import { hasPermission, travelerRolesFor } from "@/features/auth/permissions";
import { isUuid } from "@/features/maintenance/model";
import { listEscalationsPage, reportDelayError } from "@/features/delays/server";
import { ESCALATIONS_PAGE_SIZE, type Delay } from "@/features/delays/model";
import { ACTIVITY_PAGE_SIZE, DASHBOARD_PERIODS, type DashboardEvent, type DashboardPeriod } from "./dashboard";
import { loadActivityPage, reportMonitorError, requestCardUpdate } from "./server";

/** One page of a "Load more" list; `ok: false` when it could not be read (the card offers to try again). */
export type PageResponse<T> = { ok: true; items: T[]; hasMore: boolean; total?: number | null } | { ok: false };

const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;

/**
 * The "Latest activity" cards (Admin: `reports:view`; Follow-up: `fleet:view`), page by page
 * (2026-12-17): `filter` is the card's branch ("" = all) and period, `after` the last event shown
 * (null: the first page, when the Follow-up filter changes). Read-only; every input is checked here.
 */
export async function loadActivityEvents(filter: unknown, after: unknown): Promise<PageResponse<DashboardEvent>> {
  const value = filter && typeof filter === "object" ? filter as Record<string, unknown> : null;
  const branchId = value?.branchId;
  const period = value?.period;
  if (!(branchId === "" || isUuid(branchId)) || !(DASHBOARD_PERIODS as readonly unknown[]).includes(period)) return { ok: false };
  const cursor = after && typeof after === "object" ? after as Record<string, unknown> : null;
  if (after !== null && (!cursor || typeof cursor.createdAt !== "string" || !TIMESTAMP.test(cursor.createdAt) || !Number.isSafeInteger(cursor.id))) return { ok: false };
  const auth = await authorize(undefined, { readOnly: true });
  if (!auth.ok || !(hasPermission(auth.user.role, "reports:view") || hasPermission(auth.user.role, "fleet:view"))) return { ok: false };
  try {
    const page = await loadActivityPage(
      { branchId: branchId.toLowerCase(), period: period as DashboardPeriod },
      travelerRolesFor(auth.user.role),
      ACTIVITY_PAGE_SIZE,
      cursor ? { createdAt: cursor.createdAt as string, id: cursor.id as number } : null,
    );
    return { ok: true, items: page.items, hasMore: page.hasMore, total: page.total };
  } catch (error) {
    reportMonitorError("events-page", error);
    return { ok: false };
  }
}

/** The Admin dashboard's escalations (level 3) after the last one shown, in the branch filter ("" = all). `reports:view`. */
export async function loadMoreEscalations(branchId: unknown, after: unknown): Promise<PageResponse<Delay>> {
  const cursor = after && typeof after === "object" ? after as Record<string, unknown> : null;
  if (!(branchId === "" || isUuid(branchId)) || !cursor || !isUuid(cursor.id) || typeof cursor.levelAt !== "string" || !TIMESTAMP.test(cursor.levelAt)) return { ok: false };
  const auth = await authorize("reports:view", { readOnly: true });
  if (!auth.ok) return { ok: false };
  try {
    const page = await listEscalationsPage({ branchId: branchId.toLowerCase(), limit: ESCALATIONS_PAGE_SIZE, after: { levelAt: cursor.levelAt, id: cursor.id.toLowerCase() } });
    return { ok: true, items: page.items, hasMore: page.hasMore };
  } catch (error) {
    reportDelayError("escalations-page", error);
    return { ok: false };
  }
}

export type RequestUpdateResult =
  | { ok: true }
  | { ok: false; error: "invalid" | "forbidden" | "not_found" | "closed" | "already_requested" | "failed" };

const NOTE_MAX = 500;

/**
 * Follow-up "Request update" on a maintenance card: records the request in the
 * card history and notifies the vehicle's supervisor. Refused while an earlier
 * request is still unanswered, so repeats and double clicks are harmless.
 */
export async function requestCardUpdateAction(cardId: unknown, note: unknown): Promise<RequestUpdateResult> {
  if (!isUuid(cardId) || (note !== null && note !== undefined && typeof note !== "string")) return { ok: false, error: "invalid" };
  const text = typeof note === "string" ? note.trim() : "";
  if (text.length > NOTE_MAX) return { ok: false, error: "invalid" };
  const auth = await authorize("maintenance:request-update");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    const result = await requestCardUpdate(auth.user.id, cardId.toLowerCase(), text || null);
    if (result !== "ok") return { ok: false, error: result };
    revalidatePath(`/cards/${cardId}`);
    return { ok: true };
  } catch (error) {
    reportMonitorError("request-update", error);
    return { ok: false, error: "failed" };
  }
}
