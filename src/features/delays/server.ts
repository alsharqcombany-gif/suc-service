import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { displayNames } from "@/features/tracking/server";
import { readAll } from "@/lib/supabase/read-all";
import type { SystemRoleKey } from "@/lib/roles";
import {
  delaySettingsOrDefault, hearsDelay, type Delay, type DelayCursor, type DelayPage, type DelayEvent, type DelayEventKind, type DelayKind, type DelayLevel, type DelayResolution,
  type DelaySettings, type DelayStatus, type DelayType, type DelayWriteError, type ExtensionReason, type ExtensionRequest, type ExtensionStatus,
} from "./model";

/**
 * Delay records, extension requests, and monitoring settings. The tables are
 * server-only; callers authorize first (see `actions.ts`), then this module
 * reads with the service role. Every change goes through the database
 * functions of migration 20261213100000, which keep the history.
 */

export class DelayStoreError extends Error {
  readonly code: string | undefined;
  constructor(operation: string, code: string | undefined) {
    super(`delays ${operation} failed (${code ?? "unknown"})`);
    this.name = "DelayStoreError";
    this.code = code;
  }
}

export function reportDelayError(source: string, error: unknown) {
  console.error(JSON.stringify({
    level: "error",
    source: `delays:${source}`,
    errorName: error instanceof Error ? error.name : "unknown",
    message: error instanceof Error ? error.message.slice(0, 200) : undefined,
  }));
}

type Client = ReturnType<typeof createSupabaseAdminClient>;

const DELAY_COLUMNS = "id,kind,type,level,status,paused,clock_from,detected_at,level_at,responsible_id,reason,reason_by,reason_at,resolved_at,resolution,card_id,trip_id,vehicle_id,branch_id,card:maintenance_cards(card_number),vehicle:vehicles(plate_number),branch:branches(name),trip:trips(traveler_role)";
type DelayRow = {
  id: string; kind: DelayKind; type: DelayType; level: DelayLevel; status: DelayStatus; paused: boolean; clock_from: string; detected_at: string; level_at: string;
  responsible_id: string | null; reason: string | null; reason_by: string | null; reason_at: string | null; resolved_at: string | null; resolution: DelayResolution | null;
  card_id: string | null; trip_id: string | null; vehicle_id: string | null; branch_id: string | null;
  card: { card_number: number | string } | null; vehicle: { plate_number: string } | null; branch: { name: string } | null;
  trip: { traveler_role: string | null } | null;
};

async function toDelays(client: Client, rows: readonly DelayRow[]): Promise<Delay[]> {
  const ids = [...new Set(rows.flatMap((row) => [row.responsible_id, row.reason_by]).filter((id): id is string => id !== null))];
  const names = await displayNames(client, ids);
  const name = (id: string | null) => (id ? names.get(id)?.name ?? "—" : null);
  return rows.map((row) => ({
    id: row.id, kind: row.kind, type: row.type, level: row.level, status: row.status, paused: row.paused,
    clockFrom: row.clock_from, detectedAt: row.detected_at, levelAt: row.level_at,
    responsibleId: row.responsible_id, responsible: name(row.responsible_id),
    reason: row.reason, reasonBy: name(row.reason_by), reasonAt: row.reason_at,
    resolvedAt: row.resolved_at, resolution: row.resolution,
    cardId: row.card_id, cardNumber: row.card ? Number(row.card.card_number) : null, tripId: row.trip_id,
    vehicleId: row.vehicle_id, plate: row.vehicle?.plate_number ?? null, branchId: row.branch_id, branchName: row.branch?.name ?? null,
    travelerRole: row.kind === "road" ? row.trip?.traveler_role ?? null : null,
  }));
}

const OPEN_LIMIT = 2000;

/**
 * Open delays, highest level and longest at it first. `minLevel`: only from
 * that level; `responsibleId`: only theirs; `orResponsible`: that person's own
 * delays at any level in addition to `minLevel` ones. `hearing`: only those
 * this reader hears about (`hearsDelay`: by department, traveler and level,
 * 2026-12-22); pass it whenever the list is shown to a reader.
 */
export async function listOpenDelays(options: Readonly<{ minLevel?: DelayLevel; responsibleId?: string; orResponsible?: string; kind?: DelayKind; hearing?: Readonly<{ id: string; role: SystemRoleKey | null }> }> = {}): Promise<Delay[]> {
  const client = createSupabaseAdminClient();
  let query = client.from("delays").select(DELAY_COLUMNS).neq("status", "resolved");
  if (options.kind) query = query.eq("kind", options.kind);
  if (options.responsibleId) query = query.eq("responsible_id", options.responsibleId);
  if (options.minLevel && options.orResponsible) query = query.or(`level.gte.${options.minLevel},responsible_id.eq.${options.orResponsible}`);
  else if (options.minLevel) query = query.gte("level", options.minLevel);
  const { data, error } = await query.order("level", { ascending: false }).order("level_at", { ascending: true }).limit(OPEN_LIMIT);
  if (error) throw new DelayStoreError("open", error.code);
  const delays = await toDelays(client, (data ?? []) as unknown as DelayRow[]);
  const hearing = options.hearing;
  return hearing ? delays.filter((delay) => hearsDelay(hearing.id, hearing.role, delay)) : delays;
}

/**
 * One page of open delays escalated to the Admin (level 3, the highest), longest at that level
 * first (2026-12-17): the branch is filtered in the database and only `limit` rows (plus one) are
 * read; `after` continues from the last one shown (keyset on `level_at`, `id`; index
 * `delays_open_idx`). `withTotal` also counts every match in the same request, for "5 of 18".
 */
export async function listEscalationsPage(options: Readonly<{ branchId?: string; limit: number; after?: DelayCursor | null; withTotal?: boolean }>): Promise<DelayPage> {
  const client = createSupabaseAdminClient();
  let query = client.from("delays").select(DELAY_COLUMNS, options.withTotal ? { count: "exact" } : undefined).neq("status", "resolved").gte("level", 3);
  if (options.branchId) query = query.eq("branch_id", options.branchId);
  if (options.after) query = query.or(`level_at.gt."${options.after.levelAt}",and(level_at.eq."${options.after.levelAt}",id.gt.${options.after.id})`);
  const { data, error, count } = await query.order("level_at", { ascending: true }).order("id", { ascending: true }).limit(options.limit + 1);
  if (error) throw new DelayStoreError("escalations", error.code);
  const rows = (data ?? []) as unknown as DelayRow[];
  return { items: await toDelays(client, rows.slice(0, options.limit)), hasMore: rows.length > options.limit, total: options.withTotal ? count ?? null : null };
}

/** One delay (any status), or null. */
export async function getDelay(id: string): Promise<Delay | null> {
  const client = createSupabaseAdminClient();
  const { data, error } = await client.from("delays").select(DELAY_COLUMNS).eq("id", id).maybeSingle();
  if (error) throw new DelayStoreError("get", error.code);
  return data ? (await toDelays(client, [data as unknown as DelayRow]))[0] : null;
}

export type CardDelays = Readonly<{
  /** The card's open delay, if any. */
  open: Delay | null;
  /** Recent delays of the card (open first, newest first), with their history. */
  delays: readonly Readonly<{ delay: Delay; events: DelayEvent[] }>[];
  extensions: ExtensionRequest[];
  originalDueAt: string | null;
}>;

/**
 * The delay picture of one card (caller checked the card is in the reader's scope).
 * Maintenance delays only: a card's delays belong to the card's workflow, never a
 * traveller's road incident, which only the department monitoring that traveller
 * hears (2026-12-22, `delayAudienceLevel`).
 */
export async function loadCardDelays(cardId: string): Promise<CardDelays> {
  const client = createSupabaseAdminClient();
  const [delays, extensions, card] = await Promise.all([
    client.from("delays").select(DELAY_COLUMNS).eq("card_id", cardId).eq("kind", "maintenance").order("detected_at", { ascending: false }).limit(10),
    listExtensions(client, { cardId }),
    client.from("maintenance_cards").select("original_due_at").eq("id", cardId).maybeSingle(),
  ]);
  if (delays.error) throw new DelayStoreError("card", delays.error.code);
  if (card.error) throw new DelayStoreError("cardDue", card.error.code);
  const list = await toDelays(client, (delays.data ?? []) as unknown as DelayRow[]);
  const events = await delayEvents(client, list.map((delay) => delay.id));
  const sorted = [...list].sort((a, b) => Number(b.status !== "resolved") - Number(a.status !== "resolved") || Date.parse(b.detectedAt) - Date.parse(a.detectedAt));
  return {
    open: sorted.find((delay) => delay.status !== "resolved") ?? null,
    delays: sorted.map((delay) => ({ delay, events: events.get(delay.id) ?? [] })),
    extensions,
    originalDueAt: (card.data as { original_due_at: string | null } | null)?.original_due_at ?? null,
  };
}

async function delayEvents(client: Client, ids: readonly string[]): Promise<Map<string, DelayEvent[]>> {
  const result = new Map<string, DelayEvent[]>();
  if (ids.length === 0) return result;
  type Row = { id: number; delay_id: string; kind: DelayEventKind; level: DelayLevel | null; actor_id: string | null; note: string | null; created_at: string };
  const { data, error } = await client.from("delay_events").select("id,delay_id,kind,level,actor_id,note,created_at").in("delay_id", [...ids]).order("created_at", { ascending: true }).limit(1000);
  if (error) throw new DelayStoreError("events", error.code);
  const rows = (data ?? []) as Row[];
  const names = await displayNames(client, [...new Set(rows.map((row) => row.actor_id).filter((id): id is string => id !== null))]);
  for (const row of rows) {
    result.set(row.delay_id, [...(result.get(row.delay_id) ?? []), {
      id: row.id, kind: row.kind, level: row.level, actor: row.actor_id ? names.get(row.actor_id)?.name ?? "—" : null, note: row.note, createdAt: row.created_at,
    }]);
  }
  return result;
}

const EXTENSION_COLUMNS = "id,card_id,requested_by,reason,note,current_due_at,requested_due_at,status,decided_by,decided_at,decision_note,overridden,created_at,card:maintenance_cards(card_number,branch_id,vehicle:vehicles(plate_number),branch:branches(name))";
type ExtensionRow = {
  id: string; card_id: string; requested_by: string; reason: ExtensionReason; note: string | null; current_due_at: string; requested_due_at: string;
  status: ExtensionStatus; decided_by: string | null; decided_at: string | null; decision_note: string | null; overridden: boolean; created_at: string;
  card: { card_number: number | string; branch_id: string; vehicle: { plate_number: string } | null; branch: { name: string } | null } | null;
};

async function listExtensions(client: Client, filter: Readonly<{ cardId?: string; status?: ExtensionStatus; requestedBy?: string; decidedSince?: string; limit?: number }>): Promise<ExtensionRequest[]> {
  let query = client.from("card_extension_requests").select(EXTENSION_COLUMNS);
  if (filter.cardId) query = query.eq("card_id", filter.cardId);
  if (filter.status) query = query.eq("status", filter.status);
  if (filter.requestedBy) query = query.eq("requested_by", filter.requestedBy);
  if (filter.decidedSince) query = query.gte("decided_at", filter.decidedSince);
  const { data, error } = await query.order("created_at", { ascending: false }).limit(filter.limit ?? 200);
  if (error) throw new DelayStoreError("extensions", error.code);
  const rows = (data ?? []) as unknown as ExtensionRow[];
  const names = await displayNames(client, [...new Set(rows.flatMap((row) => [row.requested_by, row.decided_by]).filter((id): id is string => id !== null))]);
  const name = (id: string) => names.get(id)?.name ?? "—";
  return rows.map((row) => ({
    id: row.id, cardId: row.card_id, cardNumber: row.card ? Number(row.card.card_number) : null, plate: row.card?.vehicle?.plate_number ?? null,
    branchId: row.card?.branch_id ?? null, branchName: row.card?.branch?.name ?? null, requestedById: row.requested_by, requestedBy: name(row.requested_by), reason: row.reason, note: row.note,
    currentDueAt: row.current_due_at, requestedDueAt: row.requested_due_at, status: row.status,
    decidedBy: row.decided_by ? name(row.decided_by) : null, decidedAt: row.decided_at, decisionNote: row.decision_note, overridden: row.overridden, createdAt: row.created_at,
  }));
}

/** Pending extension requests (oldest first), for Follow-up and the Admin. */
export async function listPendingExtensions(): Promise<ExtensionRequest[]> {
  const list = await listExtensions(createSupabaseAdminClient(), { status: "pending" });
  return list.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
}

/** Recently decided requests (Admin overview, and the requester's notifications). */
export function listDecidedExtensions(filter: Readonly<{ since: string; requestedBy?: string; limit?: number }>): Promise<ExtensionRequest[]> {
  return listExtensions(createSupabaseAdminClient(), { decidedSince: filter.since, requestedBy: filter.requestedBy, limit: filter.limit });
}

export async function getExtension(id: string): Promise<{ cardId: string; requestedBy: string; status: ExtensionStatus } | null> {
  const { data, error } = await createSupabaseAdminClient().from("card_extension_requests").select("card_id,requested_by,status").eq("id", id).maybeSingle();
  if (error) throw new DelayStoreError("extension", error.code);
  const row = data as { card_id: string; requested_by: string; status: ExtensionStatus } | null;
  return row ? { cardId: row.card_id, requestedBy: row.requested_by, status: row.status } : null;
}

/** Vehicles with an open delay (maintenance or road), per branch. */
export async function delayedVehicleCounts(): Promise<Map<string, number>> {
  const { data, error } = await ((client) => readAll((from, to) => client.from("delays").select("branch_id,vehicle_id").neq("status", "resolved").order("id").range(from, to)))(createSupabaseAdminClient());
  if (error) throw new DelayStoreError("branchCounts", error.code);
  const byBranch = new Map<string, Set<string>>();
  for (const row of (data ?? []) as { branch_id: string | null; vehicle_id: string | null }[]) {
    if (!row.branch_id || !row.vehicle_id) continue;
    byBranch.set(row.branch_id, (byBranch.get(row.branch_id) ?? new Set()).add(row.vehicle_id));
  }
  return new Map([...byBranch].map(([branch, vehicles]) => [branch, vehicles.size]));
}

/** Vehicle ids with an open delay. */
export async function delayedVehicleIds(): Promise<Set<string>> {
  const { data, error } = await ((client) => readAll((from, to) => client.from("delays").select("vehicle_id").neq("status", "resolved").order("id").range(from, to)))(createSupabaseAdminClient());
  if (error) throw new DelayStoreError("vehicles", error.code);
  return new Set(((data ?? []) as { vehicle_id: string | null }[]).flatMap((row) => (row.vehicle_id ? [row.vehicle_id] : [])));
}

// ── Settings ────────────────────────────────────────────────────────────────

export async function loadDelaySettings(): Promise<Readonly<{ settings: DelaySettings; updatedAt: string | null; updatedBy: string | null }>> {
  const client = createSupabaseAdminClient();
  const { data, error } = await client.from("delay_settings").select("maintenance,road,updated_at,updated_by").eq("id", 1).maybeSingle();
  if (error) throw new DelayStoreError("settings", error.code);
  const row = data as { maintenance: unknown; road: unknown; updated_at: string; updated_by: string | null } | null;
  if (!row) return { settings: delaySettingsOrDefault(null), updatedAt: null, updatedBy: null };
  const names = row.updated_by ? await displayNames(client, [row.updated_by]) : new Map();
  return {
    settings: delaySettingsOrDefault({ maintenance: row.maintenance, road: row.road }),
    updatedAt: row.updated_at,
    updatedBy: row.updated_by ? names.get(row.updated_by)?.name ?? "—" : null,
  };
}

/** Saves validated settings; `expectedUpdatedAt` guards against overwriting someone else's change. */
export async function saveDelaySettings(actorId: string, settings: DelaySettings, expectedUpdatedAt: string | null): Promise<"ok" | "stale"> {
  let query = createSupabaseAdminClient().from("delay_settings")
    .update({ maintenance: settings.maintenance, road: settings.road, updated_by: actorId, updated_at: new Date().toISOString() }).eq("id", 1);
  if (expectedUpdatedAt) query = query.eq("updated_at", expectedUpdatedAt);
  const { data, error } = await query.select("id");
  if (error) throw new DelayStoreError("saveSettings", error.code);
  return (data ?? []).length === 1 ? "ok" : "stale";
}

// ── Writes (database functions) ─────────────────────────────────────────────

const KNOWN = /suc:(not_found|closed|no_due|invalid_due|invalid|pending|own_request|decided|superseded|resolved)/;
export type { DelayWriteError };

async function call(fn: string, args: Record<string, unknown>): Promise<{ ok: true } | { ok: false; error: DelayWriteError }> {
  const { error } = await createSupabaseAdminClient().rpc(fn, args);
  if (!error) return { ok: true };
  const known = KNOWN.exec(error.message ?? "")?.[1];
  if (known) return { ok: false, error: known as DelayWriteError };
  throw new DelayStoreError(fn, error.code);
}

export function requestExtension(actorId: string, cardId: string, reason: ExtensionReason, note: string | null, dueAt: string) {
  return call("card_extension_request", { p_card: cardId, p_actor: actorId, p_reason: reason, p_note: note, p_due: dueAt });
}

export function decideExtension(actorId: string, requestId: string, approve: boolean, note: string | null, override: boolean) {
  return call("card_extension_decide", { p_request: requestId, p_actor: actorId, p_approve: approve, p_note: note, p_override: override });
}

export function actOnDelay(actorId: string, delayId: string, action: "reason" | "acknowledge" | "note" | "resolve", note: string | null) {
  return call("delay_act", { p_delay: delayId, p_actor: actorId, p_action: action, p_note: note });
}

/** Runs the monitor now (after an action, so the page reflects it at once rather than within the minute). Failures are only logged. */
export async function runDelayMonitor(): Promise<void> {
  const { error } = await createSupabaseAdminClient().rpc("delay_monitor_run", {});
  if (error) reportDelayError("monitor", new DelayStoreError("monitor", error.code));
}
