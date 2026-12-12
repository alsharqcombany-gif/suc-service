import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { resolveRoleFromAppMetadata } from "@/features/auth/permissions";
import { listRoleAccounts } from "@/features/excellence/server";
import {
  HISTORY_LIMIT,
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

export type VaultPageData = Readonly<{
  summary: VaultSummary;
  allocations: AllocationTotal[];
  history: VaultTransaction[];
  /** True when the filtered history has more rows than were read. */
  truncated: boolean;
  people: VaultRecipientOption[];
  branches: VaultRecipientOption[];
}>;

const num = (value: number | string | null | undefined) => Number(value ?? 0);

/** Business accounts that can receive an allocation: every approved role except the system Developer. */
async function recipientPeople(): Promise<(VaultRecipientOption & { role: string })[]> {
  const accounts = await listRoleAccounts();
  return accounts.filter((account) => account.role !== "developer").map((account) => ({ id: account.id, name: account.name, detail: null, role: account.role }));
}

async function allNames(client: Client): Promise<Map<string, string>> {
  const { data, error } = await client.auth.admin.listUsers({ page: 1, perPage: 1000 });
  if (error) throw new VaultStoreError("users", error.code);
  const names = new Map<string, string>();
  for (const user of data.users) {
    const fullName = typeof user.user_metadata?.full_name === "string" ? user.user_metadata.full_name.trim() : "";
    const username = typeof user.app_metadata?.username === "string" ? user.app_metadata.username : "";
    names.set(user.id, fullName || username || "—");
  }
  return names;
}

/**
 * Everything the Vault page shows: totals, allocations per recipient, and the
 * history (newest first, at most HISTORY_LIMIT rows) filtered by kind and month.
 */
export async function loadVaultPage(filters: Readonly<{ kind: VaultKind | null; month: string | null }>): Promise<VaultPageData> {
  const client = createSupabaseAdminClient();
  let historyQuery = client.from("vault_transactions").select(COLUMNS).order("number", { ascending: false }).limit(HISTORY_LIMIT + 1);
  if (filters.kind) historyQuery = historyQuery.eq("kind", filters.kind);
  if (filters.month) {
    const { from, to } = monthBounds(filters.month);
    historyQuery = historyQuery.gte("occurred_on", from).lte("occurred_on", to);
  }

  const [summaryResult, allocationResult, historyResult, branchResult, names, people] = await Promise.all([
    client.rpc("vault_summary"),
    client.rpc("vault_allocation_totals"),
    historyQuery,
    client.from("branches").select("id,name,status").order("name"),
    allNames(client),
    recipientPeople(),
  ]);
  if (summaryResult.error) throw new VaultStoreError("summary", summaryResult.error.code);
  if (allocationResult.error) throw new VaultStoreError("allocations", allocationResult.error.code);
  if (historyResult.error) throw new VaultStoreError("history", historyResult.error.code);
  if (branchResult.error) throw new VaultStoreError("branches", branchResult.error.code);

  const branchRows = (branchResult.data ?? []) as { id: string; name: string; status: string }[];
  const branchName = new Map(branchRows.map((branch) => [branch.id, branch.name]));
  const recipientName = (type: "user" | "branch", id: string) => (type === "user" ? names.get(id) : branchName.get(id)) ?? "—";

  const rows = (historyResult.data ?? []) as unknown as Row[];
  const truncated = rows.length > HISTORY_LIMIT;
  const visible = rows.slice(0, HISTORY_LIMIT);

  // Links between originals and reversals, for the rows shown (either side may be outside the page).
  const ids = visible.map((row) => row.id);
  const originalIds = visible.flatMap((row) => (row.reverses_id ? [row.reverses_id] : []));
  const [reversals, originals] = await Promise.all([
    ids.length ? client.from("vault_transactions").select("reverses_id,number").in("reverses_id", ids) : Promise.resolve({ data: [], error: null }),
    originalIds.length ? client.from("vault_transactions").select("id,number").in("id", originalIds) : Promise.resolve({ data: [], error: null }),
  ]);
  if (reversals.error) throw new VaultStoreError("reversals", reversals.error.code);
  if (originals.error) throw new VaultStoreError("originals", originals.error.code);
  const reversedBy = new Map(((reversals.data ?? []) as { reverses_id: string; number: number | string }[]).map((row) => [row.reverses_id, num(row.number)]));
  const originalNumber = new Map(((originals.data ?? []) as { id: string; number: number | string }[]).map((row) => [row.id, num(row.number)]));

  const history: VaultTransaction[] = visible.map((row) => {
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
      recordedBy: names.get(row.recorded_by) ?? "—",
      createdAt: row.created_at,
    };
  });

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

  return {
    summary,
    allocations,
    history,
    truncated,
    people: people.map(({ id, name, role }) => ({ id, name, detail: role })).sort((a, b) => a.name.localeCompare(b.name, "ar")),
    branches: branchRows.filter((branch) => branch.status === "active").map((branch) => ({ id: branch.id, name: branch.name, detail: null })),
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
