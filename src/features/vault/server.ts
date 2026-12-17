import "server-only";
import { inChunks } from "@/lib/supabase/in-chunks";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { resolveRoleFromAppMetadata } from "@/features/auth/permissions";
import { accountLabel } from "@/features/auth/display-name";
import {
  HISTORY_PAGE_SIZE,
  monthBounds,
  vaultErrorFromDb,
  type AllocationTotal,
  type RecordableKind,
  type ReversalInput,
  type VaultError,
  type VaultInput,
  type VaultKind,
  type VaultSummary,
  type VaultTransaction,
} from "./model";
import { loadAccounts } from "@/features/auth/account-directory";

/**
 * Vault ledger (server-only table `vault_transactions`, migration
 * 20261212120000). Callers authorize `vault:manage` first; this module reads
 * and writes with the service role. The balance rule, numbering, reversal
 * rules and the card paid sync are enforced by the database.
 */

export class VaultStoreError extends Error {
  readonly code: string | undefined;
  constructor(operation: string, code: string | undefined) {
    super(`vault ${operation} failed (${code ?? "unknown"})`);
    this.name = "VaultStoreError";
    this.code = code;
  }
}

export function reportVaultError(source: string, error: unknown) {
  console.error(JSON.stringify({
    level: "error",
    source: `vault:${source}`,
    errorName: error instanceof Error ? error.name : "unknown",
    code: error instanceof VaultStoreError ? error.code : undefined,
    message: error instanceof Error ? error.message.slice(0, 200) : undefined,
  }));
}

type Client = ReturnType<typeof createSupabaseAdminClient>;

type Row = {
  id: string; number: number | string; kind: VaultKind; reversed_kind: RecordableKind | null; direction: "in" | "out";
  amount_sar: number | string; occurred_on: string; source: string; purpose: string; reference: string | null;
  recipient_user_id: string | null; recipient_branch_id: string | null; maintenance_card_id: string | null;
  reverses_id: string | null; balance_after: number | string; recorded_by: string; created_at: string;
  card: { card_number: number | string } | null;
};
const COLUMNS = "id,number,kind,reversed_kind,direction,amount_sar,occurred_on,source,purpose,reference,recipient_user_id,recipient_branch_id,maintenance_card_id,reverses_id,balance_after,recorded_by,created_at,card:maintenance_cards(card_number)";

export type VaultRecipientOption = Readonly<{ id: string; name: string; detail: string | null }>;

export type VaultHistoryPage = Readonly<{ items: VaultTransaction[]; hasMore: boolean }>;

export type VaultPageData = Readonly<{
  summary: VaultSummary;
  allocations: AllocationTotal[];
  /** First page of the filtered history, newest first (`HISTORY_PAGE_SIZE`); "Load more" reads the rest. */
  history: VaultHistoryPage;
  /** Transactions matching the filters (all of them, not only the pages read). */
  historyTotal: number;
  people: VaultRecipientOption[];
  branches: VaultRecipientOption[];
}>;

export type VaultFilters = Readonly<{ kind: VaultKind | null; month: string | null }>;

const num = (value: number | string | null | undefined) => Number(value ?? 0);

/** The history filters as column conditions (kind; month as an inclusive date range). */
function filterConditions(filters: VaultFilters): { kind: string | null; from: string | null; to: string | null } {
  const bounds = filters.month ? monthBounds(filters.month) : null;
  return { kind: filters.kind, from: bounds?.from ?? null, to: bounds?.to ?? null };
}

/** Display names of these accounts (`accountLabel`). */
async function namesOf(client: Client, ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const users = await loadAccounts(client, { ids: [...new Set(ids)] }).catch((error: { code?: string }) => { throw new VaultStoreError("users", error.code); });
  return new Map(users.map((user) => [user.id, accountLabel(user)]));
}

/**
 * A page of the history, newest first (`number` is unique, so pages never skip or repeat a row),
 * after transaction `after`, with the kind and month filters. `names` gives display names already
 * read; any other account on the page is read here.
 */
async function historyPage(client: Client, filters: VaultFilters, after: number | null, limit: number, branchName: Map<string, string>, names?: Map<string, string>): Promise<VaultHistoryPage> {
  const where = filterConditions(filters);
  let query = client.from("vault_transactions").select(COLUMNS);
  if (where.kind) query = query.eq("kind", where.kind);
  if (where.from && where.to) query = query.gte("occurred_on", where.from).lte("occurred_on", where.to);
  if (after !== null) query = query.lt("number", after);
  const { data, error } = await query.order("number", { ascending: false }).limit(limit + 1);
  if (error) throw new VaultStoreError("history", error.code);
  const rows = (data ?? []) as unknown as Row[];
  const visible = rows.slice(0, limit);

  // Links between originals and reversals, for the rows shown (either side may be outside the page).
  const ids = visible.map((row) => row.id);
  const originalIds = visible.flatMap((row) => (row.reverses_id ? [row.reverses_id] : []));
  const people = visible.flatMap((row) => [row.recorded_by, ...(row.recipient_user_id ? [row.recipient_user_id] : [])]);
  const [reversals, originals, more] = await Promise.all([
    inChunks(ids, (chunk) => client.from("vault_transactions").select("reverses_id,number").in("reverses_id", chunk)),
    inChunks(originalIds, (chunk) => client.from("vault_transactions").select("id,number").in("id", chunk)),
    namesOf(client, people.filter((id) => !names?.has(id))),
  ]);
  if (reversals.error) throw new VaultStoreError("reversals", reversals.error.code);
  if (originals.error) throw new VaultStoreError("originals", originals.error.code);
  const reversedBy = new Map(((reversals.data ?? []) as { reverses_id: string; number: number | string }[]).map((row) => [row.reverses_id, num(row.number)]));
  const originalNumber = new Map(((originals.data ?? []) as { id: string; number: number | string }[]).map((row) => [row.id, num(row.number)]));
  const nameOf = (id: string) => names?.get(id) ?? more.get(id);
  const recipientName = (type: "user" | "branch", id: string) => (type === "user" ? nameOf(id) : branchName.get(id)) ?? "—";

  const items: VaultTransaction[] = visible.map((row) => {
    const recipientType = row.recipient_user_id ? "user" : row.recipient_branch_id ? "branch" : null;
    const recipientId = row.recipient_user_id ?? row.recipient_branch_id;
    return {
      id: row.id,
      number: num(row.number),
      kind: row.kind,
      reversedKind: row.reversed_kind,
      direction: row.direction,
      amount: num(row.amount_sar),
      occurredOn: row.occurred_on,
      source: row.source,
      purpose: row.purpose,
      reference: row.reference,
      recipient: recipientType && recipientId ? { type: recipientType, id: recipientId, name: recipientName(recipientType, recipientId) } : null,
      card: row.maintenance_card_id && row.card ? { id: row.maintenance_card_id, number: num(row.card.card_number) } : null,
      reversesNumber: row.reverses_id ? originalNumber.get(row.reverses_id) ?? null : null,
      reversedByNumber: reversedBy.get(row.id) ?? null,
      balanceAfter: num(row.balance_after),
      recordedBy: nameOf(row.recorded_by) ?? "—",
      createdAt: row.created_at,
    };
  });
  return { items, hasMore: rows.length > limit };
}

async function branchRows(client: Client) {
  const { data, error } = await client.from("branches").select("id,name,status").order("name");
  if (error) throw new VaultStoreError("branches", error.code);
  return (data ?? []) as { id: string; name: string; status: string }[];
}

/** The history after transaction `after` (server action "Load more"). Callers authorize `vault:manage`. */
export async function loadVaultHistory(filters: VaultFilters, after: number): Promise<VaultHistoryPage> {
  const client = createSupabaseAdminClient();
  const branches = await branchRows(client);
  return historyPage(client, filters, after, HISTORY_PAGE_SIZE, new Map(branches.map((branch) => [branch.id, branch.name])));
}

/**
 * Everything the Vault page shows: totals, allocations per recipient, and the first page of the
 * history (newest first) filtered by kind and month. Every account is read once: for the names
 * shown and for the allocation recipients (every approved role except the system Developer).
 */
export async function loadVaultPage(filters: VaultFilters): Promise<VaultPageData> {
  const client = createSupabaseAdminClient();
  const where = filterConditions(filters);
  let countQuery = client.from("vault_transactions").select("id", { count: "exact", head: true });
  if (where.kind) countQuery = countQuery.eq("kind", where.kind);
  if (where.from && where.to) countQuery = countQuery.gte("occurred_on", where.from).lte("occurred_on", where.to);
  const [summaryResult, allocationResult, count, branches, users] = await Promise.all([
    client.rpc("vault_summary"),
    client.rpc("vault_allocation_totals"),
    countQuery,
    branchRows(client),
    loadAccounts(client).catch((error: { code?: string }) => { throw new VaultStoreError("users", error.code); }),
  ]);
  if (summaryResult.error) throw new VaultStoreError("summary", summaryResult.error.code);
  if (allocationResult.error) throw new VaultStoreError("allocations", allocationResult.error.code);
  if (count.error) throw new VaultStoreError("count", count.error.code);

  const names = new Map(users.map((user) => [user.id, accountLabel(user)]));
  const branchName = new Map(branches.map((branch) => [branch.id, branch.name]));
  const recipientName = (type: "user" | "branch", id: string) => (type === "user" ? names.get(id) : branchName.get(id)) ?? "—";
  const history = await historyPage(client, filters, null, HISTORY_PAGE_SIZE, branchName, names);

  const summaryRow = ((summaryResult.data ?? []) as Record<string, number | string | null>[])[0] ?? {};
  const summary: VaultSummary = {
    balance: num(summaryRow.balance),
    deposits: num(summaryRow.deposits),
    expenses: num(summaryRow.expenses),
    allocations: num(summaryRow.allocations),
    transactions: num(summaryRow.transactions),
    reversals: num(summaryRow.reversals),
    lastRecordedAt: typeof summaryRow.last_recorded_at === "string" ? summaryRow.last_recorded_at : null,
  };

  const allocations: AllocationTotal[] = ((allocationResult.data ?? []) as { recipient_user_id: string | null; recipient_branch_id: string | null; amount: number | string; allocations: number | string; last_occurred_on: string }[])
    .flatMap((row) => {
      const type = row.recipient_user_id ? "user" as const : row.recipient_branch_id ? "branch" as const : null;
      const id = row.recipient_user_id ?? row.recipient_branch_id;
      return type && id ? [{ type, id, name: recipientName(type, id), amount: num(row.amount), allocations: num(row.allocations), lastOccurredOn: row.last_occurred_on }] : [];
    });

  // Allocation recipients: business accounts with an approved role, except the system Developer.
  const people = users.flatMap((user) => {
    const role = resolveRoleFromAppMetadata(user.app_metadata);
    return role && role !== "developer" ? [{ id: user.id, name: accountLabel(user), detail: role }] : [];
  });
  return {
    summary,
    allocations,
    history,
    historyTotal: count.count ?? 0,
    people: people.sort((a, b) => a.name.localeCompare(b.name, "ar")),
    branches: branches.filter((branch) => branch.status === "active").map((branch) => ({ id: branch.id, name: branch.name, detail: null })),
  };
}

type Result = { ok: true; number: number } | { ok: false; error: VaultError };

/** A retried submission (same request id) returns the transaction already recorded. */
async function existingByRequest(client: Client, requestId: string): Promise<number | null> {
  const { data, error } = await client.from("vault_transactions").select("number").eq("request_id", requestId).maybeSingle();
  if (error) throw new VaultStoreError("request", error.code);
  return data ? num((data as { number: number | string }).number) : null;
}

async function insert(client: Client, row: Record<string, unknown>, requestId: string): Promise<Result> {
  const { data, error } = await client.from("vault_transactions").insert(row).select("number").single();
  if (!error) return { ok: true, number: num((data as { number: number | string }).number) };
  if (error.code === "23505") {
    const number = await existingByRequest(client, requestId);
    if (number !== null) return { ok: true, number };
    return { ok: false, error: "alreadyReversed" };
  }
  const known = vaultErrorFromDb(error.message);
  if (known) return { ok: false, error: known };
  throw new VaultStoreError("insert", error.code);
}

/** Records a deposit, an expense (optionally for a maintenance card), or an allocation. */
export async function recordTransaction(actorId: string, input: VaultInput): Promise<Result> {
  const client = createSupabaseAdminClient();
  const already = await existingByRequest(client, input.requestId);
  if (already !== null) return { ok: true, number: already };

  let cardId: string | null = null;
  if (input.cardNumber !== null) {
    const { data, error } = await client.from("maintenance_cards").select("id").eq("card_number", input.cardNumber).maybeSingle();
    if (error) throw new VaultStoreError("card", error.code);
    if (!data) return { ok: false, error: "cardNotFound" };
    cardId = (data as { id: string }).id;
  }

  if (input.recipient?.type === "user") {
    const { data, error } = await client.auth.admin.getUserById(input.recipient.id);
    if (error && error.status !== 404) throw new VaultStoreError("recipient", error.code);
    const role = data?.user ? resolveRoleFromAppMetadata(data.user.app_metadata) : null;
    if (!role || role === "developer") return { ok: false, error: "recipientNotFound" };
  } else if (input.recipient?.type === "branch") {
    const { data, error } = await client.from("branches").select("id").eq("id", input.recipient.id).maybeSingle();
    if (error) throw new VaultStoreError("recipient", error.code);
    if (!data) return { ok: false, error: "recipientNotFound" };
  }

  return insert(client, {
    request_id: input.requestId,
    kind: input.kind,
    amount_sar: input.amount,
    occurred_on: input.occurredOn,
    source: input.source,
    purpose: input.purpose,
    reference: input.reference,
    recipient_user_id: input.recipient?.type === "user" ? input.recipient.id : null,
    recipient_branch_id: input.recipient?.type === "branch" ? input.recipient.id : null,
    maintenance_card_id: cardId,
    recorded_by: actorId,
  }, input.requestId);
}

/**
 * Reverses a transaction: the database copies its amount, recipient and card,
 * flips the direction, and refuses a second reversal or a reversal of a
 * reversal. The reversal is dated today (Riyadh) and its source names the original.
 */
export async function reverseTransaction(actorId: string, input: ReversalInput, today: string): Promise<Result> {
  const client = createSupabaseAdminClient();
  const already = await existingByRequest(client, input.requestId);
  if (already !== null) return { ok: true, number: already };
  const { data, error } = await client.from("vault_transactions").select("number").eq("id", input.transactionId).maybeSingle();
  if (error) throw new VaultStoreError("original", error.code);
  if (!data) return { ok: false, error: "notFound" };
  return insert(client, {
    request_id: input.requestId,
    kind: "reversal",
    reverses_id: input.transactionId,
    // Placeholders: the trigger replaces amount and direction with the original's.
    amount_sar: "0.01",
    direction: "in",
    occurred_on: today,
    source: `VT-${num((data as { number: number | string }).number)}`,
    purpose: input.reason,
    recorded_by: actorId,
  }, input.requestId);
}
