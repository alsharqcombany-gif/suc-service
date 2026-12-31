import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { serverBranchOf } from "@/features/auth/server-branch";
import { AT_WORKSHOP_STAGES, isPastDue, type CardSummary } from "@/features/maintenance/model";
import { listBranchOptions, listCards, type Actor, type BranchOption } from "@/features/maintenance/server";
import { recordId, storedEarlier } from "@/features/offline/context";
import { formatPhone } from "@/lib/phone";
import { readAll } from "@/lib/supabase/read-all";
import {
  averageScore,
  workshopPerformance,
  workshopState,
  type Rating,
  type WorkshopError,
  type WorkshopInput,
  type WorkshopKind,
  type WorkshopPerformance,
  type WorkshopSummary,
} from "./model";

/**
 * Workshop directory storage (server-only tables). Callers authorize
 * `workshops:manage`. Every supervisor sees the directory and rates
 * workshops; editing is limited to the account that added the workshop, the
 * supervisor of its branch, and the Developer support account. Card counts
 * and card lists only include the viewer's own cards (maintenance scope).
 */

export class WorkshopStoreError extends Error {
  readonly code: string | undefined;
  constructor(operation: string, code: string | undefined) {
    super(`workshops ${operation} failed (${code ?? "unknown"})`);
    this.name = "WorkshopStoreError";
    this.code = code;
  }
}

export function reportWorkshopError(source: string, error: unknown) {
  console.error(JSON.stringify({
    level: "error",
    source: `workshops:${source}`,
    errorName: error instanceof Error ? error.name : "unknown",
    message: error instanceof Error ? error.message.slice(0, 200) : undefined,
  }));
}

type CenterRow = {
  id: string;
  name: string;
  kind: WorkshopKind;
  status: "active" | "inactive";
  branch_id: string | null;
  address: string | null;
  contact_name: string | null;
  contact_phone: string | null;
  technicians: string[] | null;
  notes: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  latitude: number | string | null;
  branch: { name: string; supervisor_id: string | null } | null;
};

type RatingRow = { center_id: string; rated_by: string; quality: number; speed: number; cost: number; service: number };

const CENTER_COLUMNS = "id,name,kind,status,branch_id,address,contact_name,contact_phone,technicians,notes,created_by,created_at,updated_at,latitude,branch:branches!maintenance_centers_branch_id_fkey(name,supervisor_id)";

function canEdit(row: CenterRow, actor: Actor): boolean {
  return actor.unrestricted || row.created_by === actor.id || (row.branch?.supervisor_id ?? null) === actor.id;
}

function toSummary(row: CenterRow, actor: Actor, cards: readonly CardSummary[], ratings: readonly RatingRow[], now: number): WorkshopSummary {
  const own = cards.filter((card) => card.centerId === row.id);
  const open = own.filter((card) => card.stage !== "closed");
  const pastDue = open.filter((card) => isPastDue(card, now)).length;
  const centerRatings = ratings.filter((rating) => rating.center_id === row.id);
  const mine = centerRatings.find((rating) => rating.rated_by === actor.id);
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    status: row.status,
    state: workshopState(row.status, pastDue),
    branchId: row.branch_id,
    branchName: row.branch?.name ?? null,
    address: row.address,
    contactName: row.contact_name,
    contactPhone: row.contact_phone ? formatPhone(row.contact_phone) : null,
    technicians: row.technicians ?? [],
    notes: row.notes,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    hasGeofence: row.latitude !== null,
    canEdit: canEdit(row, actor),
    openCards: open.length,
    vehiclesAtWorkshop: new Set(open.filter((card) => AT_WORKSHOP_STAGES.includes(card.stage)).map((card) => card.vehicleId)).size,
    pastDueCards: pastDue,
    ratingAverage: averageScore(centerRatings),
    ratingCount: centerRatings.length,
    myRating: mine ? { quality: mine.quality, speed: mine.speed, cost: mine.cost, service: mine.service } : null,
  };
}

async function fetchRatings(client: SupabaseClient, centerId?: string): Promise<RatingRow[]> {
  const { data, error } = await readAll((from, to) => {
    const query = client.from("workshop_ratings").select("center_id,rated_by,quality,speed,cost,service");
    return (centerId ? query.eq("center_id", centerId) : query).order("center_id").order("rated_by").range(from, to);
  });
  if (error) throw new WorkshopStoreError("ratings", error.code);
  return (data ?? []) as RatingRow[];
}

export type WorkshopsWorkspace = Readonly<{ workshops: WorkshopSummary[]; branches: BranchOption[]; generatedAt: string }>;

export async function loadWorkshops(actor: Actor, now: number = Date.now()): Promise<WorkshopsWorkspace> {
  const client = createSupabaseAdminClient();
  const [centers, cards, ratings, branches] = await Promise.all([
    client.from("maintenance_centers").select(CENTER_COLUMNS).order("name").limit(1000),
    listCards(client, actor),
    fetchRatings(client),
    branchChoices(client, actor),
  ]);
  if (centers.error) throw new WorkshopStoreError("list", centers.error.code);
  const rows = (centers.data ?? []) as unknown as CenterRow[];
  return { workshops: rows.map((row) => toSummary(row, actor, cards, ratings, now)), branches, generatedAt: new Date(now).toISOString() };
}

export type WorkshopDetail = Readonly<{ workshop: WorkshopSummary; cards: CardSummary[]; performance: WorkshopPerformance; branches: BranchOption[] }>;

export async function loadWorkshop(actor: Actor, id: string, now: number = Date.now()): Promise<WorkshopDetail | null> {
  const client = createSupabaseAdminClient();
  const [center, cards, ratings, branches] = await Promise.all([
    client.from("maintenance_centers").select(CENTER_COLUMNS).eq("id", id).maybeSingle(),
    listCards(client, actor, { centerId: id }),
    fetchRatings(client, id),
    branchChoices(client, actor),
  ]);
  if (center.error) throw new WorkshopStoreError("detail", center.error.code);
  if (!center.data) return null;
  const row = center.data as unknown as CenterRow;
  return { workshop: toSummary(row, actor, cards, ratings, now), cards, performance: workshopPerformance(cards), branches };
}

function columns(input: WorkshopInput) {
  return {
    name: input.name,
    kind: input.kind,
    branch_id: input.branchId,
    address: input.address,
    contact_name: input.contactName,
    contact_phone: input.contactPhone,
    technicians: input.technicians,
    notes: input.notes,
  };
}

function storeFailure(operation: string, code: string | undefined): WorkshopError {
  if (code === "23505") return "duplicate";
  if (code === "23503") return "branch";
  if (code === "23514" || code === "22P02") return "invalid";
  throw new WorkshopStoreError(operation, code);
}

async function activeBranch(client: SupabaseClient, branchId: string | null): Promise<boolean> {
  if (branchId === null) return true;
  const { data, error } = await client.from("branches").select("status").eq("id", branchId).maybeSingle();
  if (error) throw new WorkshopStoreError("branch", error.code);
  return data !== null && (data as { status: string }).status !== "inactive";
}

export type WorkshopWrite<T = undefined> = Readonly<{ ok: true; value: T } | { ok: false; error: WorkshopError }>;

/** A supervisor may tie a workshop only to their own server-held branch, or to none (branch isolation, 2026-12-15). */
async function branchAllowed(client: SupabaseClient, actor: Actor, branchId: string | null): Promise<boolean> {
  if (actor.unrestricted || branchId === null) return true;
  return (await serverBranchOf(client, actor.id)) === branchId;
}

/** Branch choices in the workshop form: every branch for the Developer, the supervisor's own branch otherwise. */
async function branchChoices(client: SupabaseClient, actor: Actor): Promise<BranchOption[]> {
  const branches = await listBranchOptions(client);
  if (actor.unrestricted) return branches;
  const own = await serverBranchOf(client, actor.id);
  return branches.filter((branch) => branch.id === own);
}

export async function createWorkshop(actor: Actor, input: WorkshopInput): Promise<WorkshopWrite<string>> {
  const client = createSupabaseAdminClient();
  if (!(await branchAllowed(client, actor, input.branchId))) return { ok: false, error: "branch" };
  if (!(await activeBranch(client, input.branchId))) return { ok: false, error: "branch" };
  const { data, error } = await client.from("maintenance_centers").insert({ ...recordId(), ...columns(input), created_by: actor.id }).select("id").single();
  const earlier = storedEarlier(error?.code);
  if (earlier) return { ok: true, value: earlier };
  if (error || !data) return { ok: false, error: storeFailure("create", error?.code) };
  return { ok: true, value: (data as { id: string }).id };
}

async function editableRow(client: SupabaseClient, actor: Actor, id: string): Promise<CenterRow | WorkshopError> {
  const { data, error } = await client.from("maintenance_centers").select(CENTER_COLUMNS).eq("id", id).maybeSingle();
  if (error) throw new WorkshopStoreError("read", error.code);
  if (!data) return "not_found";
  const row = data as unknown as CenterRow;
  return canEdit(row, actor) ? row : "forbidden";
}

export async function updateWorkshop(actor: Actor, id: string, input: WorkshopInput, expectedUpdatedAt: string): Promise<WorkshopWrite> {
  const client = createSupabaseAdminClient();
  const row = await editableRow(client, actor, id);
  if (typeof row === "string") return { ok: false, error: row };
  if (input.branchId !== row.branch_id && !(await branchAllowed(client, actor, input.branchId))) return { ok: false, error: "branch" };
  if (input.branchId !== row.branch_id && !(await activeBranch(client, input.branchId))) return { ok: false, error: "branch" };
  const { data, error } = await client.from("maintenance_centers").update(columns(input)).eq("id", id).eq("updated_at", expectedUpdatedAt).select("id");
  if (error) return { ok: false, error: storeFailure("update", error.code) };
  return (data ?? []).length === 1 ? { ok: true, value: undefined } : { ok: false, error: "stale" };
}

/** Workshops are deactivated, never deleted (cards keep referring to them). */
export async function setWorkshopActive(actor: Actor, id: string, active: boolean): Promise<WorkshopWrite> {
  const client = createSupabaseAdminClient();
  const row = await editableRow(client, actor, id);
  if (typeof row === "string") return { ok: false, error: row };
  const { error } = await client.from("maintenance_centers").update({ status: active ? "active" : "inactive" }).eq("id", id);
  if (error) return { ok: false, error: storeFailure("status", error.code) };
  return { ok: true, value: undefined };
}

/** One rating per workshop and rater; saving again replaces it. */
export async function rateWorkshop(actor: Actor, id: string, rating: Rating): Promise<WorkshopWrite> {
  const client = createSupabaseAdminClient();
  const exists = await client.from("maintenance_centers").select("id").eq("id", id).maybeSingle();
  if (exists.error) throw new WorkshopStoreError("rateRead", exists.error.code);
  if (!exists.data) return { ok: false, error: "not_found" };
  const { error } = await client.from("workshop_ratings").upsert({ center_id: id, rated_by: actor.id, ...rating }, { onConflict: "center_id,rated_by" });
  if (error) return { ok: false, error: storeFailure("rate", error.code) };
  return { ok: true, value: undefined };
}
