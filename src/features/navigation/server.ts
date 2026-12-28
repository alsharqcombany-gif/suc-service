import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { REQUESTABLE_ROLES } from "@/features/auth/accounts";
import type { CurrentUser } from "@/features/auth/session";
import type { SystemRoleKey, TravelerRole } from "@/lib/roles";
import { travelerRolesFor } from "@/features/auth/permissions";
import { delayedVehicleCounts } from "@/features/delays/server";
import { isPastDue } from "@/features/maintenance/model";
import { listCards } from "@/features/maintenance/server";
import { loadUnreadTickets, supportActorOf } from "@/features/support/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { lateFleetCounts, navBadgeKeys, sumCounts, type LateCard, type NavBadgeKey, type NavBadges } from "./model";

/**
 * Sidebar badge counts (rules in `./model.ts`). Every count is an exact
 * database count (`head: true`) or a read of the few rows that are late or
 * open; no list is read just to be counted. Each count is scoped to the
 * signed-in account and its role, and fails on its own (null).
 */

type Client = SupabaseClient;
type Reader = Readonly<{ id: string; role: SystemRoleKey }>;

export class NavBadgeStoreError extends Error {
  readonly code: string | undefined;
  constructor(operation: string, code: string | undefined) {
    super(`nav badge ${operation} failed (${code ?? "unknown"})`);
    this.name = "NavBadgeStoreError";
    this.code = code;
  }
}

export function reportNavBadgeError(source: string, error: unknown) {
  console.error(JSON.stringify({
    level: "error",
    source: `nav-badges:${source}`,
    errorName: error instanceof Error ? error.name : "unknown",
    message: error instanceof Error ? error.message.slice(0, 200) : undefined,
  }));
}

function counted(operation: string, result: { count: number | null; error: { code?: string } | null }): number {
  if (result.error) throw new NavBadgeStoreError(operation, result.error.code);
  return result.count ?? 0;
}

/** Open registration requests (pending, or being approved), as the Accounts tab lists them. */
async function countAccountRequests(client: Client): Promise<number> {
  return counted("accountRequests", await client.from("registration_requests").select("id", { count: "exact", head: true })
    .in("status", ["pending", "approving"]).in("requested_role", [...REQUESTABLE_ROLES]));
}

/**
 * Accounts with an open trip (the unique index allows one per account), among the travelers the
 * reader monitors (`travelerRolesFor`, 2026-12-22: Drivers for Applications, the rest for Follow-up).
 */
async function countOnTheRoad(client: Client, scope: readonly TravelerRole[]): Promise<number> {
  if (scope.length === 0) return 0;
  return counted("onTheRoad", await client.from("trips").select("id", { count: "exact", head: true })
    .is("ended_at", null).not("started_at", "is", null).in("traveler_role", [...scope]));
}

/** Finished worker tasks awaiting review (partial index `worker_work_reports_pending_idx`). */
async function countPendingReviews(client: Client): Promise<number> {
  return counted("pendingReviews", await client.from("worker_work_reports").select("id", { count: "exact", head: true }).eq("status", "pending"));
}

/** Workers' re-evaluation requests waiting for the Admin's decision. */
async function countEvaluationRequests(client: Client): Promise<number> {
  return counted("evaluationRequests", await client.from("work_report_appeals").select("id", { count: "exact", head: true }).eq("status", "open"));
}

/** Assigned tasks not yet started where the reader is responsible or backup. */
async function countNewTasks(client: Client, userId: string): Promise<number> {
  return counted("newTasks", await client.from("assigned_tasks").select("id", { count: "exact", head: true })
    .eq("status", "new").or(`assignee_id.eq.${userId},backup_id.eq.${userId}`));
}

/** Notifications about the system that the Developer has not read (one Developer account, so one reading time). */
async function countSystemEvents(client: Client): Promise<number> {
  const { data, error } = await client.rpc("system_events_unseen");
  if (error) throw new NavBadgeStoreError("systemEvents", error.code);
  return Number(data ?? 0);
}

/** Which of these workshops are active (an inactive workshop is never "late"). */
async function activeCenters(client: Client, ids: ReadonlySet<string>): Promise<Set<string>> {
  if (ids.size === 0) return new Set();
  const { data, error } = await client.from("maintenance_centers").select("id").in("id", [...ids]).eq("status", "active");
  if (error) throw new NavBadgeStoreError("centers", error.code);
  return new Set(((data ?? []) as { id: string }[]).map((row) => row.id));
}

/** Follow-up (every branch): vehicles needing action and late workshops, from the past-due open cards and flagged vehicles. */
async function fleetCounts(client: Client, now: number): Promise<{ vehiclesNeedingAction: number; lateWorkshops: number }> {
  const [late, flagged] = await Promise.all([
    client.from("maintenance_cards").select("vehicle_id,maintenance_center_id").eq("status", "open").lt("due_at", new Date(now).toISOString()).limit(5000),
    client.from("vehicles").select("id").eq("status", "needs_follow_up").limit(5000),
  ]);
  if (late.error) throw new NavBadgeStoreError("lateCards", late.error.code);
  if (flagged.error) throw new NavBadgeStoreError("flaggedVehicles", flagged.error.code);
  const cards: LateCard[] = ((late.data ?? []) as { vehicle_id: string | null; maintenance_center_id: string | null }[])
    .map((row) => ({ vehicleId: row.vehicle_id, centerId: row.maintenance_center_id }));
  const centers = await activeCenters(client, new Set(cards.flatMap((card) => (card.centerId ? [card.centerId] : []))));
  return lateFleetCounts(cards, ((flagged.data ?? []) as { id: string }[]).map((row) => row.id), centers);
}

/** Supervisor (own scope, the same cards as the Maintenance cards page): open cards and late workshops. */
async function supervisorCounts(client: Client, reader: Reader, now: number): Promise<{ openCards: number; lateWorkshops: number }> {
  const cards = await listCards(client, { id: reader.id, unrestricted: reader.role === "developer" });
  const pastDue = cards.filter((card) => isPastDue(card, now)).map((card) => ({ vehicleId: card.vehicleId, centerId: card.centerId }));
  const centers = await activeCenters(client, new Set(pastDue.flatMap((card) => (card.centerId ? [card.centerId] : []))));
  return { openCards: cards.filter((card) => card.stage !== "closed").length, lateWorkshops: lateFleetCounts(pastDue, [], centers).lateWorkshops };
}

const supervisorRole = (role: SystemRoleKey) => navBadgeKeys(role).includes("openCards");

/** Runs a loader; a failure is reported and gives null for its badges only. */
function settle<T>(source: string, load: () => Promise<T>): Promise<T | null> {
  return load().catch((error: unknown) => { reportNavBadgeError(source, error); return null; });
}

/** The reader's sidebar counts: only the badges its role shows and is allowed (see `navBadgeKeys`); `only`: just these of them. */
export async function loadNavBadges(user: Pick<CurrentUser, "id"> & { role: SystemRoleKey }, only: ReadonlySet<string> | null = null, now: number = Date.now()): Promise<NavBadges> {
  const keys = new Set<NavBadgeKey>(navBadgeKeys(user.role).filter((key) => !only || only.has(key)));
  if (keys.size === 0) return {};
  const client = createSupabaseAdminClient();
  const reader: Reader = { id: user.id, role: user.role };
  const supervisor = supervisorRole(user.role) && (keys.has("openCards") || keys.has("lateWorkshops"));
  const [support, accountRequests, delayed, onTheRoad, fleet, own, pendingReviews, evaluationRequests, newTasks, systemEvents] = await Promise.all([
    keys.has("support") ? settle("support", async () => (await loadUnreadTickets(supportActorOf(reader))).length) : null,
    keys.has("accountRequests") ? settle("accountRequests", () => countAccountRequests(client)) : null,
    keys.has("delayedVehicles") ? settle("delayedVehicles", async () => sumCounts(await delayedVehicleCounts())) : null,
    keys.has("onTheRoad") ? settle("onTheRoad", () => countOnTheRoad(client, travelerRolesFor(user.role))) : null,
    !supervisorRole(user.role) && (keys.has("vehiclesNeedingAction") || keys.has("lateWorkshops")) ? settle("fleet", () => fleetCounts(client, now)) : null,
    supervisor ? settle("supervisor", () => supervisorCounts(client, reader, now)) : null,
    keys.has("pendingReviews") ? settle("pendingReviews", () => countPendingReviews(client)) : null,
    keys.has("evaluationRequests") ? settle("evaluationRequests", () => countEvaluationRequests(client)) : null,
    keys.has("newTasks") ? settle("newTasks", () => countNewTasks(client, reader.id)) : null,
    keys.has("systemEvents") ? settle("systemEvents", () => countSystemEvents(client)) : null,
  ]);
  const badges: Partial<Record<NavBadgeKey, number | null>> = {};
  if (keys.has("support")) badges.support = support;
  if (keys.has("accountRequests")) badges.accountRequests = accountRequests;
  if (keys.has("delayedVehicles")) badges.delayedVehicles = delayed;
  if (keys.has("onTheRoad")) badges.onTheRoad = onTheRoad;
  if (keys.has("vehiclesNeedingAction")) badges.vehiclesNeedingAction = fleet?.vehiclesNeedingAction ?? null;
  if (keys.has("openCards")) badges.openCards = own?.openCards ?? null;
  // Late workshops: the Supervisor's own cards, or every branch for Follow-up.
  if (keys.has("lateWorkshops")) badges.lateWorkshops = (supervisor ? own?.lateWorkshops : fleet?.lateWorkshops) ?? null;
  if (keys.has("pendingReviews")) badges.pendingReviews = pendingReviews;
  if (keys.has("evaluationRequests")) badges.evaluationRequests = evaluationRequests;
  if (keys.has("newTasks")) badges.newTasks = newTasks;
  if (keys.has("systemEvents")) badges.systemEvents = systemEvents;
  return badges;
}
