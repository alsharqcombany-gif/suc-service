import "server-only";
import { syncContext } from "@/features/offline/context";
import { getFaultCategory, listFaultCategories } from "./fault-types-server";
import type { FaultCategory } from "./fault-types";
import type { SupabaseClient } from "@supabase/supabase-js";
import { findVehicleByPlate } from "@/features/vehicles/register";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { serverBranchOf } from "@/features/auth/server-branch";
import type { TravelerRole } from "@/lib/roles";

export { serverBranchOf };
import { displayNames, endCardTrips, endTrip, startLinkedTrip, type LinkedTripTarget } from "@/features/tracking/server";
import { listCardPhotosForViewer } from "@/features/photos/server";
import type { UploadedPhoto } from "@/features/photos/model";
import { readAll } from "@/lib/supabase/read-all";
import { SCOPE_VEHICLE, scopeConditions, withScope, type Scope } from "./scope";
import {
  cardErrorFromDb,
  type CardError,
  type CardFormValues,
  type CardSummary,
  type FaultType,
  type FaultTypeNames,
  type HoldReason,
  type InspectionInput,
  type Priority,
  type Stage,
  type StageInput,
  type Transport,
  TRANSIT_STAGES,
} from "./model";

/**
 * Maintenance cards storage. The tables are server-only; callers authorize
 * `maintenance:manage` first. Every read and write is limited to cards of
 * vehicles the actor supervises or of branches the actor supervises
 * (`unrestricted` is only for the Developer support account). Writes that
 * change the workflow go through SECURITY DEFINER functions that check the
 * same scope inside one transaction.
 */

export type Actor = Readonly<{ id: string; unrestricted: boolean }>;

export class MaintenanceStoreError extends Error {
  readonly code: string | undefined;
  constructor(operation: string, code: string | undefined) {
    super(`maintenance ${operation} failed (${code ?? "unknown"})`);
    this.name = "MaintenanceStoreError";
    this.code = code;
  }
}

export function reportMaintenanceError(source: string, error: unknown) {
  console.error(JSON.stringify({
    level: "error",
    source: `maintenance:${source}`,
    errorName: error instanceof Error ? error.name : "unknown",
    message: error instanceof Error ? error.message.slice(0, 200) : undefined,
  }));
}

type Client = SupabaseClient;
type DbError = { code?: string; message?: string } | null;

/** A known business error from a database function, or a thrown store error. */
function failure(operation: string, error: DbError): CardError {
  const known = cardErrorFromDb(error?.message);
  if (known) return known;
  if (error?.code === "23505") return "open_card_exists";
  if (error?.code === "23514" || error?.code === "22P02" || error?.code === "23502") return "invalid";
  throw new MaintenanceStoreError(operation, error?.code);
}

const num = (value: number | string | null): number | null => (value === null ? null : Number(value));

// ── Scope ───────────────────────────────────────────────────────────────────

/**
 * Cards and vehicles a supervisor may see: the vehicles they supervise and the branch they
 * supervise, both limited to their own server-held branch (strict branch isolation,
 * 2026-12-15; the database function `maintenance_card_in_scope` applies the same rule).
 *
 * Kept as conditions, never as a list of vehicle ids: a list travels in the request URL, and about
 * 430 vehicles overflowed it, so the Supervisor's pages did not open at all (QA 2026-12-24).
 */
export async function loadScope(client: Client, actor: Actor): Promise<Scope> {
  if (actor.unrestricted) return "all";
  const branchId = await serverBranchOf(client, actor.id);
  if (branchId === null) return "none";
  const { data, error } = await client.from("branches").select("id").eq("supervisor_id", actor.id).eq("id", branchId).maybeSingle();
  if (error) throw new MaintenanceStoreError("scopeBranches", error.code);
  return { supervisorId: actor.id, branchId, headsBranch: data !== null };
}

// ── Reads ───────────────────────────────────────────────────────────────────

const SUMMARY_COLUMNS = [
  "id", "card_number", "title", "vehicle_id", "branch_id", "fault_type", "priority", "stage", "hold_reason", "hold_note",
  "hold_resume_stage", "maintenance_center_id", "due_at", "workshop_entry_at", "follow_up_after_hours", "estimated_cost_sar",
  "actual_cost_sar", "opened_at", "stage_changed_at", "updated_at", "closed_at",
  "vehicle:vehicles(plate_number)", "branch:branches(name)", "center:maintenance_centers(name,kind)",
  // Names of a category the Admin added (migration 20261213180000); null for built-in ones.
  "fault:maintenance_fault_types(names)",
].join(",");

type SummaryRow = {
  id: string;
  card_number: number;
  title: string;
  vehicle_id: string;
  branch_id: string;
  fault_type: FaultType;
  priority: Priority;
  stage: Stage;
  hold_reason: HoldReason | null;
  hold_note: string | null;
  hold_resume_stage: Stage | null;
  maintenance_center_id: string | null;
  due_at: string | null;
  workshop_entry_at: string | null;
  follow_up_after_hours: number | null;
  estimated_cost_sar: number | string | null;
  actual_cost_sar: number | string | null;
  opened_at: string;
  stage_changed_at: string;
  updated_at: string;
  closed_at: string | null;
  vehicle: { plate_number: string } | null;
  branch: { name: string } | null;
  center: { name: string; kind: "internal" | "external" } | null;
  fault: { names: FaultTypeNames | null } | null;
};

function toSummary(row: SummaryRow): CardSummary {
  return {
    id: row.id,
    number: Number(row.card_number),
    title: row.title,
    plate: row.vehicle?.plate_number ?? "—",
    vehicleId: row.vehicle_id,
    branchId: row.branch_id,
    branchName: row.branch?.name ?? "—",
    faultType: row.fault_type,
    faultTypeNames: row.fault?.names ?? null,
    priority: row.priority,
    stage: row.stage,
    holdReason: row.hold_reason,
    holdNote: row.hold_note,
    holdResumeStage: row.hold_resume_stage,
    centerId: row.maintenance_center_id,
    centerName: row.center?.name ?? null,
    centerKind: row.center?.kind ?? null,
    dueAt: row.due_at,
    workshopEntryAt: row.workshop_entry_at,
    followUpAfterHours: row.follow_up_after_hours,
    estimatedCost: num(row.estimated_cost_sar),
    actualCost: num(row.actual_cost_sar),
    openedAt: row.opened_at,
    stageChangedAt: row.stage_changed_at,
    updatedAt: row.updated_at,
    closedAt: row.closed_at,
  };
}

/**
 * Cards in the actor's scope, newest activity first; every one unless `limit` is given.
 * `excludeTest`: leave out test/demo cards (`is_test`), for summaries and reports only.
 */
export async function listCards(client: Client, actor: Actor, options: { centerId?: string; vehicleId?: string; limit?: number; excludeTest?: boolean } = {}): Promise<CardSummary[]> {
  const filter = scopeConditions(await loadScope(client, actor));
  if (filter === null) return [];
  const limit = options.limit ?? Infinity;
  // Page by page: one request returns at most 1000 rows, whatever the limit (2026-12-24).
  const { data, error } = await readAll((from, to) => {
    let query = client.from("maintenance_cards").select(`${SUMMARY_COLUMNS},${SCOPE_VEHICLE}`);
    if (filter !== "all") query = withScope(query, filter);
    if (options.centerId) query = query.eq("maintenance_center_id", options.centerId);
    if (options.vehicleId) query = query.eq("vehicle_id", options.vehicleId);
    if (options.excludeTest) query = query.eq("is_test", false);
    return query.order("updated_at", { ascending: false }).order("id").range(from, Math.min(to, limit - 1));
  }, { max: Math.min(limit, 100_000) });
  if (error) throw new MaintenanceStoreError("listCards", error.code);
  return (data as unknown as SummaryRow[]).map(toSummary);
}

export type BranchOption = Readonly<{ id: string; name: string }>;
export type CenterOption = Readonly<{ id: string; name: string; kind: "internal" | "external"; technicians: string[]; branchId: string | null }>;

export async function listBranchOptions(client: Client): Promise<BranchOption[]> {
  const { data, error } = await client.from("branches").select("id,name").neq("status", "inactive").order("name").limit(1000);
  if (error) throw new MaintenanceStoreError("branches", error.code);
  return (data ?? []) as BranchOption[];
}

export async function listCenterOptions(client: Client): Promise<CenterOption[]> {
  const { data, error } = await client.from("maintenance_centers").select("id,name,kind,technicians,branch_id").eq("status", "active").order("name").limit(1000);
  if (error) throw new MaintenanceStoreError("centers", error.code);
  return ((data ?? []) as { id: string; name: string; kind: "internal" | "external"; technicians: string[] | null; branch_id: string | null }[])
    .map((row) => ({ id: row.id, name: row.name, kind: row.kind, technicians: row.technicians ?? [], branchId: row.branch_id }));
}

/** A vehicle offered for a new card. `hasOpenCard`: shown but not selectable, a vehicle has one open card at a time. */
export type CardVehicleChoice = Readonly<{ id: string; plate: string; hasOpenCard: boolean }>;

/**
 * Vehicles the actor may open a card for, by plate, with the rule `maintenance_card_create` enforces: their own branch's
 * vehicles, all of them for the branch's Supervisor, otherwise those assigned to them or to nobody.
 */
export async function listCardVehicles(client: Client, actor: Actor): Promise<CardVehicleChoice[]> {
  const scope = await loadScope(client, actor);
  if (scope === "none") return [];
  const { data, error } = await readAll((from, to) => {
    let query = client.from("vehicles").select("id,plate_number,cards:maintenance_cards!vehicle_id(id)").eq("cards.status", "open");
    if (scope !== "all") {
      query = query.eq("branch_id", scope.branchId);
      if (!scope.headsBranch) query = query.or(`supervisor_id.is.null,supervisor_id.eq.${scope.supervisorId}`);
    }
    return query.order("plate_number").order("id").range(from, to);
  });
  if (error) throw new MaintenanceStoreError("cardVehicles", error.code);
  return (data as unknown as { id: string; plate_number: string; cards: { id: string }[] }[])
    .map((row) => ({ id: row.id, plate: row.plate_number, hasOpenCard: row.cards.length > 0 }));
}

export type CardsWorkspace = Readonly<{ cards: CardSummary[]; vehicles: CardVehicleChoice[]; centers: CenterOption[]; faultTypes: FaultCategory[]; generatedAt: string }>;

export async function loadCardsWorkspace(actor: Actor): Promise<CardsWorkspace> {
  const client = createSupabaseAdminClient();
  const [cards, vehicles, centers, faultTypes] = await Promise.all([
    listCards(client, actor), listCardVehicles(client, actor), listCenterOptions(client), listFaultCategories(),
  ]);
  return { cards, vehicles, centers, faultTypes, generatedAt: new Date().toISOString() };
}

export type CardTask = Readonly<{ id: string; title: string; completedAt: string | null; completedBy: string | null; createdAt: string }>;
export type CardEvent = Readonly<{ id: number; kind: string; fromStage: Stage | null; toStage: Stage | null; holdReason: HoldReason | null; note: string | null; actor: string; createdAt: string }>;
/** `travelerId`: the traveling account (its tracking page opens the trip, 2026-12-17). */
export type CardTrip = Readonly<{ id: string; number: number; traveler: string; travelerId: string | null; destination: string | null; startedAt: string | null; endedAt: string | null }>;

export type CardDetail = CardSummary & Readonly<{
  description: string | null;
  transportBy: Transport | null;
  expectedDurationHours: number | null;
  technicians: string[];
  notes: string | null;
  paid: number;
  vehicleStatus: string | null;
  vehicleDescription: string | null;
  openedBy: string;
  closedBy: string | null;
  inspection: Readonly<{ result: string; resolved: boolean | null; recurring: boolean | null; notes: string | null; by: string; at: string }> | null;
  inspectionApproved: boolean;
  tasks: CardTask[];
  events: CardEvent[];
  trips: CardTrip[];
  photos: UploadedPhoto[];
}>;

type DetailRow = SummaryRow & {
  description: string | null;
  transport_by: Transport | null;
  expected_duration_hours: number | string | null;
  technicians: string[] | null;
  notes: string | null;
  paid_sar: number | string;
  opened_by: string | null;
  closed_by: string | null;
  inspection_result: string | null;
  inspection_resolved: boolean | null;
  inspection_recurring: boolean | null;
  inspection_notes: string | null;
  inspection_by: string | null;
  inspection_at: string | null;
  final_inspection_approved_at: string | null;
  vehicle: { plate_number: string; status: string; description: string | null } | null;
};

/** Whether the card exists and is in the actor's scope. */
export async function cardInScope(client: Client, actor: Actor, cardId: string): Promise<boolean> {
  if (actor.unrestricted) {
    const { data, error } = await client.from("maintenance_cards").select("id").eq("id", cardId).maybeSingle();
    if (error) throw new MaintenanceStoreError("cardExists", error.code);
    return data !== null;
  }
  const { data, error } = await client.rpc("maintenance_card_in_scope", { p_card: cardId, p_actor: actor.id });
  if (error) throw new MaintenanceStoreError("cardScope", error.code);
  return data === true;
}

/**
 * One card with its tasks, timeline and linked trips. `travelers` (the monitoring
 * departments' view, 2026-12-22): only trips of these traveller roles are listed, and the
 * "trip started" timeline entries of the other trips are left out, so Follow-up never sees
 * a Driver's trip on a card (Applications owns those). Omitted: every linked trip (the
 * card's own branch: Admin, Supervisor).
 */
export async function loadCardDetail(actor: Actor, cardId: string, travelers?: readonly TravelerRole[]): Promise<CardDetail | null> {
  const client = createSupabaseAdminClient();
  if (!(await cardInScope(client, actor, cardId))) return null;
  const columns = `${SUMMARY_COLUMNS.replace("vehicle:vehicles(plate_number)", "vehicle:vehicles(plate_number,status,description)")},description,transport_by,expected_duration_hours,technicians,notes,paid_sar,opened_by,closed_by,inspection_result,inspection_resolved,inspection_recurring,inspection_notes,inspection_by,inspection_at,final_inspection_approved_at`;
  const [card, tasks, events, trips] = await Promise.all([
    client.from("maintenance_cards").select(columns).eq("id", cardId).maybeSingle(),
    client.from("maintenance_tasks").select("id,title,completed_at,completed_by,created_at").eq("card_id", cardId).order("created_at").limit(200),
    client.from("maintenance_card_events").select("id,kind,from_stage,to_stage,hold_reason,note,actor_id,created_at").eq("card_id", cardId).order("created_at", { ascending: false }).limit(200),
    client.from("trips").select("id,trip_number,driver_id,destination,started_at,ended_at,traveler_role").eq("maintenance_card_id", cardId).order("created_at", { ascending: false }).limit(50),
  ]);
  if (card.error) throw new MaintenanceStoreError("detail", card.error.code);
  if (tasks.error) throw new MaintenanceStoreError("tasks", tasks.error.code);
  if (events.error) throw new MaintenanceStoreError("events", events.error.code);
  if (trips.error) throw new MaintenanceStoreError("trips", trips.error.code);
  if (!card.data) return null;
  const row = card.data as unknown as DetailRow;
  type TaskRow = { id: string; title: string; completed_at: string | null; completed_by: string | null; created_at: string };
  type EventRow = { id: number; kind: string; from_stage: Stage | null; to_stage: Stage | null; hold_reason: HoldReason | null; note: string | null; actor_id: string | null; created_at: string };
  type TripRow = { id: string; trip_number: number; driver_id: string; destination: string | null; started_at: string | null; ended_at: string | null; traveler_role: string | null };
  const taskRows = (tasks.data ?? []) as TaskRow[];
  const allTrips = (trips.data ?? []) as TripRow[];
  const inScope = (trip: TripRow) => travelers === undefined || travelers.some((role) => role === trip.traveler_role);
  const tripRows = allTrips.filter(inScope);
  const hidden = allTrips.filter((trip) => !inScope(trip));
  const hiddenTravelers = new Set(hidden.map((trip) => trip.driver_id));
  const hiddenNumbers = new Set(hidden.map((trip) => `TR-${trip.trip_number}`));
  const eventRows = ((events.data ?? []) as EventRow[]).filter((event) => event.kind !== "trip_started"
    || !((event.actor_id !== null && hiddenTravelers.has(event.actor_id)) || (event.note !== null && hiddenNumbers.has(event.note))));
  const ids = [row.opened_by, row.closed_by, row.inspection_by, ...taskRows.map((task) => task.completed_by), ...eventRows.map((event) => event.actor_id), ...tripRows.map((trip) => trip.driver_id)]
    .filter((id): id is string => typeof id === "string");
  const [names, photos] = await Promise.all([displayNames(client, [...new Set(ids)]), listCardPhotosForViewer(cardId)]);
  const name = (id: string | null) => (id ? names.get(id)?.name ?? "—" : "—");
  return {
    ...toSummary(row),
    description: row.description,
    transportBy: row.transport_by,
    expectedDurationHours: num(row.expected_duration_hours),
    technicians: row.technicians ?? [],
    notes: row.notes,
    paid: Number(row.paid_sar ?? 0),
    vehicleStatus: row.vehicle?.status ?? null,
    vehicleDescription: row.vehicle?.description ?? null,
    openedBy: name(row.opened_by),
    closedBy: row.closed_by ? name(row.closed_by) : null,
    inspection: row.inspection_result && row.inspection_at
      ? { result: row.inspection_result, resolved: row.inspection_resolved, recurring: row.inspection_recurring, notes: row.inspection_notes, by: name(row.inspection_by), at: row.inspection_at }
      : null,
    inspectionApproved: row.final_inspection_approved_at !== null,
    tasks: taskRows.map((task) => ({ id: task.id, title: task.title, completedAt: task.completed_at, completedBy: task.completed_by ? name(task.completed_by) : null, createdAt: task.created_at })),
    events: eventRows.map((event) => ({ id: event.id, kind: event.kind, fromStage: event.from_stage, toStage: event.to_stage, holdReason: event.hold_reason, note: event.note, actor: name(event.actor_id), createdAt: event.created_at })),
    trips: tripRows.map((trip) => ({ id: trip.id, number: Number(trip.trip_number), traveler: name(trip.driver_id), travelerId: trip.driver_id, destination: trip.destination, startedAt: trip.started_at, endedAt: trip.ended_at })),
    photos,
  };
}

// ── Writes ──────────────────────────────────────────────────────────────────

export type WriteResult<T = undefined> = Readonly<{ ok: true; value: T } | { ok: false; error: CardError }>;

export async function internalCenterIds(client: Client): Promise<Set<string>> {
  const { data, error } = await client.from("maintenance_centers").select("id").eq("kind", "internal").limit(1000);
  if (error) throw new MaintenanceStoreError("internalCenters", error.code);
  return new Set(((data ?? []) as { id: string }[]).map((row) => row.id));
}

export async function createCard(actor: Actor, input: CardFormValues): Promise<WriteResult<string>> {
  const client = createSupabaseAdminClient();
  // The SQL compares plates as text: give it the registered spelling, so another one does not register a second vehicle.
  const registered = await findVehicleByPlate(client, input.plate, input.branchId, (operation, code) => new MaintenanceStoreError(operation, code));
  const sync = syncContext();
  if (sync?.replay && registered) {
    // Opened by an earlier request whose answer was lost: a vehicle has one open card.
    const earlier = await client.from("maintenance_cards").select("id").eq("vehicle_id", registered.id).eq("opened_by", actor.id).gte("opened_at", sync.firstAt).order("opened_at").limit(1);
    if (earlier.error) throw new MaintenanceStoreError("earlier", earlier.error.code);
    const found = (earlier.data ?? [])[0] as { id: string } | undefined;
    if (found) return { ok: true, value: found.id };
  }
  const { data, error } = await client.rpc("maintenance_card_create", {
    p_actor: actor.id,
    p_unrestricted: actor.unrestricted,
    p_plate: registered?.plate_number ?? input.plate,
    p_branch: input.branchId,
    p_description: input.description,
    p_fault_type: input.faultType,
    p_priority: input.priority,
    p_center: input.centerId,
    p_transport: input.transportBy,
    p_duration: input.expectedDurationHours,
    p_cost: input.estimatedCost,
    p_entry: input.workshopEntryAt,
    p_follow_up: input.followUpAfterHours,
    p_due: input.dueAt,
    p_technicians: input.technicians,
    p_notes: input.notes,
  });
  if (error) return { ok: false, error: failure("create", error) };
  return { ok: true, value: data as string };
}

/** Edits the card details (not its vehicle, branch, or stage). `expectedUpdatedAt` guards against lost updates. */
export async function updateCard(actor: Actor, cardId: string, input: CardFormValues, actualCost: number | null, expectedUpdatedAt: string): Promise<WriteResult> {
  const client = createSupabaseAdminClient();
  if (!(await cardInScope(client, actor, cardId))) return { ok: false, error: "not_found" };
  if (input.centerId) {
    const center = await client.from("maintenance_centers").select("id,status").eq("id", input.centerId).maybeSingle();
    if (center.error) throw new MaintenanceStoreError("center", center.error.code);
    const current = await client.from("maintenance_cards").select("maintenance_center_id").eq("id", cardId).maybeSingle();
    if (current.error) throw new MaintenanceStoreError("currentCenter", current.error.code);
    const unchanged = (current.data as { maintenance_center_id: string | null } | null)?.maintenance_center_id === input.centerId;
    // A deactivated workshop can stay on a card that already uses it, but cannot be newly chosen.
    if (!center.data || (!unchanged && (center.data as { status: string }).status !== "active")) return { ok: false, error: "workshop" };
  }
  // Delay monitoring (2026-12-13): the expected completion is set once; afterwards only an approved extension moves it.
  const due = await client.from("maintenance_cards").select("due_at,fault_type").eq("id", cardId).maybeSingle();
  if (due.error) throw new MaintenanceStoreError("currentDue", due.error.code);
  const currentCard = due.data as { due_at: string | null; fault_type: string } | null;
  const dueLocked = currentCard?.due_at != null;
  // A card keeps a category hidden after it was chosen, but cannot be moved to a hidden one (also enforced by the database).
  if (currentCard && currentCard.fault_type !== input.faultType) {
    const category = await getFaultCategory(input.faultType);
    if (!category || category.hidden) return { ok: false, error: "fault_type" };
  }
  const { data, error } = await client
    .from("maintenance_cards")
    .update({
      title: input.description.split("\n")[0].slice(0, 200).trim() || input.description.slice(0, 200),
      description: input.description,
      fault_type: input.faultType,
      priority: input.priority,
      maintenance_center_id: input.centerId,
      transport_by: input.transportBy,
      expected_duration_hours: input.expectedDurationHours,
      estimated_cost_sar: input.estimatedCost,
      actual_cost_sar: actualCost,
      workshop_entry_at: input.workshopEntryAt,
      follow_up_after_hours: input.followUpAfterHours,
      ...(dueLocked ? {} : { due_at: input.dueAt }),
      technicians: input.technicians,
      notes: input.notes,
    })
    .eq("id", cardId)
    .eq("status", "open")
    .eq("updated_at", expectedUpdatedAt)
    .select("id");
  if (error) return { ok: false, error: failure("update", error) };
  if ((data ?? []).length === 0) {
    const state = await client.from("maintenance_cards").select("status").eq("id", cardId).maybeSingle();
    if (state.error) throw new MaintenanceStoreError("updateState", state.error.code);
    return { ok: false, error: (state.data as { status: string } | null)?.status === "closed" ? "closed" : "stale" };
  }
  await recordEvent(client, cardId, actor.id, "updated", null);
  return { ok: true, value: undefined };
}

async function recordEvent(client: Client, cardId: string, actorId: string, kind: "updated" | "task_added" | "task_completed" | "trip_started", note: string | null) {
  const { error } = await client.from("maintenance_card_events").insert({ card_id: cardId, actor_id: actorId, kind, note: note?.slice(0, 1000) ?? null });
  // History is informative: the change itself is saved, so log and continue.
  if (error) reportMaintenanceError("event", new MaintenanceStoreError("event", error.code));
}

export async function setCardStage(actor: Actor, cardId: string, input: StageInput, expectedUpdatedAt: string | null): Promise<WriteResult<string>> {
  const client = createSupabaseAdminClient();
  const { data, error } = await client.rpc("maintenance_card_set_stage", {
    p_actor: actor.id,
    p_unrestricted: actor.unrestricted,
    p_card: cardId,
    p_next: input.next,
    p_hold_reason: input.holdReason,
    p_hold_note: input.holdNote,
    p_note: input.note,
    p_expected: expectedUpdatedAt,
  });
  if (error) return { ok: false, error: failure("stage", error) };
  // The stage is saved; a trip problem is logged, never reported as a failed stage change.
  await syncCardTrip(actor, cardId).catch((tripError: unknown) => reportMaintenanceError("cardTrip", tripError));
  return { ok: true, value: data as string };
}

export { TRANSIT_STAGES };

type TripCardRow = {
  stage: Stage;
  vehicle_id: string;
  branch_id: string | null;
  maintenance_center_id: string | null;
  center: { name: string } | null;
  branch: { name: string } | null;
};

/**
 * Keeps the card's trip in step with its stage (user decision, 2026-12-06):
 * entering a transit stage opens a trip for the person who moved the card,
 * even if nobody pressed "start"; leaving transit (other than to "on hold")
 * ends it. A trip already serving the card is kept. If that person has an
 * open trip without a card, it is linked; one for another card is ended
 * first (one open trip per person).
 */
export async function syncCardTrip(actor: Actor, cardId: string): Promise<void> {
  const client = createSupabaseAdminClient();
  const { data, error } = await client
    .from("maintenance_cards")
    .select("stage,vehicle_id,branch_id,maintenance_center_id,center:maintenance_centers(name),branch:branches(name)")
    .eq("id", cardId)
    .maybeSingle();
  if (error) throw new MaintenanceStoreError("tripCard", error.code);
  if (!data) return;
  const card = data as unknown as TripCardRow;
  if (!TRANSIT_STAGES.includes(card.stage)) {
    if (card.stage !== "on_hold") await endCardTrips(cardId);
    return;
  }

  const open = await client.from("trips").select("id,driver_id,maintenance_card_id").is("ended_at", null).or(`maintenance_card_id.eq.${cardId},driver_id.eq.${actor.id}`);
  if (open.error) throw new MaintenanceStoreError("tripOpen", open.error.code);
  const rows = (open.data ?? []) as { id: string; driver_id: string; maintenance_card_id: string | null }[];
  if (rows.some((row) => row.maintenance_card_id === cardId)) return;
  const own = rows.find((row) => row.driver_id === actor.id);
  if (own && own.maintenance_card_id === null) {
    const { error: linkError } = await client.from("trips").update({ maintenance_card_id: cardId, vehicle_id: card.vehicle_id }).eq("id", own.id).is("ended_at", null);
    if (linkError) throw new MaintenanceStoreError("tripLink", linkError.code);
    await recordEvent(client, cardId, actor.id, "trip_started", null);
    return;
  }
  if (own) await endTrip(actor.id);

  const target: LinkedTripTarget = card.stage === "to_workshop"
    ? { type: "center", id: card.maintenance_center_id, name: card.center?.name ?? "الورشة" }
    : { type: "branch", id: card.branch_id, name: card.branch?.name ?? "الفرع" };
  const result = await startLinkedTrip(actor.id, target, { vehicleId: card.vehicle_id, cardId, expectedArrivalAt: null });
  if (!result.ok) return;
  await recordEvent(client, cardId, actor.id, "trip_started", result.tripNumber === null ? null : `TR-${result.tripNumber}`);
}

export async function saveInspection(actor: Actor, cardId: string, input: InspectionInput, expectedUpdatedAt: string): Promise<WriteResult> {
  const client = createSupabaseAdminClient();
  const { error } = await client.rpc("maintenance_card_save_inspection", {
    p_actor: actor.id,
    p_unrestricted: actor.unrestricted,
    p_card: cardId,
    p_result: input.result,
    p_resolved: input.resolved,
    p_recurring: input.recurring,
    p_notes: input.notes,
    p_expected: expectedUpdatedAt,
  });
  if (error) return { ok: false, error: failure("inspection", error) };
  return { ok: true, value: undefined };
}

export async function addTask(actor: Actor, cardId: string, title: string): Promise<WriteResult> {
  const client = createSupabaseAdminClient();
  if (!(await cardInScope(client, actor, cardId))) return { ok: false, error: "not_found" };
  const sync = syncContext();
  const { error } = await client.from("maintenance_tasks").insert({ ...(sync ? { id: sync.opId } : {}), card_id: cardId, title });
  // Added by an earlier request whose answer was lost.
  if (error?.code === "23505" && sync?.replay) return { ok: true, value: undefined };
  if (error) return { ok: false, error: error.code === "23514" ? "closed" : failure("addTask", error) };
  await recordEvent(client, cardId, actor.id, "task_added", title);
  return { ok: true, value: undefined };
}

/** Marks a task complete (idempotent: completing it twice keeps the first completion). */
export async function completeTask(actor: Actor, cardId: string, taskId: string): Promise<WriteResult> {
  const client = createSupabaseAdminClient();
  if (!(await cardInScope(client, actor, cardId))) return { ok: false, error: "not_found" };
  const { data, error } = await client
    .from("maintenance_tasks")
    .update({ completed_by: actor.id, completed_at: new Date().toISOString() })
    .eq("id", taskId)
    .eq("card_id", cardId)
    .is("completed_at", null)
    .select("title");
  if (error) return { ok: false, error: error.code === "23514" ? "closed" : failure("completeTask", error) };
  const done = (data ?? []) as { title: string }[];
  if (done.length === 0) {
    const exists = await client.from("maintenance_tasks").select("id").eq("id", taskId).eq("card_id", cardId).maybeSingle();
    if (exists.error) throw new MaintenanceStoreError("taskExists", exists.error.code);
    return exists.data ? { ok: true, value: undefined } : { ok: false, error: "task" };
  }
  await recordEvent(client, cardId, actor.id, "task_completed", done[0].title);
  return { ok: true, value: undefined };
}

/**
 * A Driver's trip for a card (started from a supervisor's transport task)
 * only adds the card history entry: card stages stay with the supervisor.
 */
export async function noteDriverTripStarted(driverId: string, cardId: string, tripNumber: number | null): Promise<void> {
  await recordEvent(createSupabaseAdminClient(), cardId, driverId, "trip_started", tripNumber === null ? null : `TR-${tripNumber}`);
}

/** Called after a trip linked to a card starts: records it, and moves a just-detected card to "on the way to the workshop". */
export async function noteTripStarted(actor: Actor, cardId: string, tripNumber: number | null): Promise<void> {
  const client = createSupabaseAdminClient();
  await recordEvent(client, cardId, actor.id, "trip_started", tripNumber === null ? null : `TR-${tripNumber}`);
  const { data, error } = await client.from("maintenance_cards").select("stage").eq("id", cardId).maybeSingle();
  if (error) throw new MaintenanceStoreError("tripStage", error.code);
  if ((data as { stage: Stage } | null)?.stage !== "detected") return;
  const result = await setCardStage(actor, cardId, { next: "to_workshop", holdReason: null, holdNote: null, note: tripNumber === null ? null : `TR-${tripNumber}` }, null);
  if (!result.ok) reportMaintenanceError("tripStage", new Error(result.error));
}
