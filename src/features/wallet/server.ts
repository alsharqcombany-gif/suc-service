import "server-only";
import { fileKey, putFile, syncContext, takeBackFile } from "@/features/offline/context";
import { createHash, randomBytes } from "node:crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { loadAccounts } from "@/features/auth/account-directory";
import { accountLabel } from "@/features/auth/display-name";
import { resolveRoleFromAppMetadata } from "@/features/auth/permissions";
import { detectStoredImage, PHOTO_MAX_BYTES } from "@/features/photos/model";
import { cardInScope, listCards } from "@/features/maintenance/server";
import { addPartsFromSpending } from "@/features/inventory/server";
import {
  ENTRY_PAGE_SIZE,
  EMPTY_TOTALS,
  MESSAGES_PER_HOUR,
  linkedEndings,
  type BankLink,
  type BankMessage,
  type BankMessageOutcome,
  type ClassifyInput,
  type LinkInput,
  type ManualInput,
  type WalletCategory,
  type WalletEntry,
  type WalletError,
  type WalletTotals,
} from "./model";
import { normalizeSms, parseBankSms } from "./sms";

/**
 * Maintenance Supervisor bank account (migration 20261222200000). Tables are server-only; callers
 * authorize first (`wallet:own` for one's own account, `wallet:review` for the Admin), except the
 * bank text address, which is authorized by its private token. Amounts, the balance and reversals
 * follow database rules; the card paid sync is a trigger.
 */

const BUCKET = "wallet-invoices";
const SIGNED_URL_SECONDS = 3600;
const TOKEN_BYTES = 32;

export class WalletStoreError extends Error {
  readonly code: string | undefined;
  constructor(operation: string, code: string | undefined) {
    super(`wallet ${operation} failed (${code ?? "unknown"})`);
    this.name = "WalletStoreError";
    this.code = code;
  }
}

export function reportWalletError(source: string, error: unknown) {
  console.error(JSON.stringify({
    level: "error",
    source: `wallet:${source}`,
    errorName: error instanceof Error ? error.name : "unknown",
    code: error instanceof WalletStoreError ? error.code : undefined,
    message: error instanceof Error ? error.message.slice(0, 200) : undefined,
  }));
}

type Client = ReturnType<typeof createSupabaseAdminClient>;
const num = (value: number | string | null | undefined) => Number(value ?? 0);
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

// ── Link ────────────────────────────────────────────────────────────────────

type LinkRow = { user_id: string; bank_name: string; account_last4: string; card_last4: string | null; linked_at: string; last_message_at: string | null };

function toLink(row: LinkRow): BankLink {
  return { bankName: row.bank_name, accountLast4: row.account_last4, cardLast4: row.card_last4, linkedAt: row.linked_at, lastMessageAt: row.last_message_at };
}

async function readLink(client: Client, userId: string): Promise<BankLink | null> {
  const { data, error } = await client.from("supervisor_bank_links").select("user_id,bank_name,account_last4,card_last4,linked_at,last_message_at").eq("user_id", userId).maybeSingle();
  if (error) throw new WalletStoreError("link", error.code);
  return data ? toLink(data as LinkRow) : null;
}

/**
 * Links (or relinks) the account and returns the private token of its bank text address, shown once.
 * Relinking replaces the token, so a leaked address stops working.
 */
export async function linkBankAccount(userId: string, input: LinkInput): Promise<{ token: string; link: BankLink }> {
  const client = createSupabaseAdminClient();
  const token = randomBytes(TOKEN_BYTES).toString("base64url");
  const { data, error } = await client.from("supervisor_bank_links").upsert({
    user_id: userId,
    bank_name: input.bankName,
    account_last4: input.accountLast4,
    card_last4: input.cardLast4,
    token_hash: sha256(token),
    linked_at: new Date().toISOString(),
  }, { onConflict: "user_id" }).select("user_id,bank_name,account_last4,card_last4,linked_at,last_message_at").single();
  if (error || !data) throw new WalletStoreError("linkSave", error?.code);
  return { token, link: toLink(data as LinkRow) };
}

/** Removes the link: the address stops working; entries already recorded stay. */
export async function unlinkBankAccount(userId: string): Promise<void> {
  const client = createSupabaseAdminClient();
  const { error } = await client.from("supervisor_bank_links").delete().eq("user_id", userId);
  if (error) throw new WalletStoreError("unlink", error.code);
}

// ── Bank texts ──────────────────────────────────────────────────────────────

export type TextResult = Readonly<{ outcome: BankMessageOutcome; number: number | null }>;

async function logMessage(client: Client, userId: string, via: "bank_sms" | "pasted", outcome: BankMessageOutcome, entryId: string | null, body: string | null) {
  const { error } = await client.from("supervisor_bank_messages").insert({ user_id: userId, via, outcome, entry_id: entryId, body: outcome === "unreadable" ? body : null });
  if (error) reportWalletError("messageLog", new WalletStoreError("messageLog", error.code));
}

/** Supervisor's name and server-held branch. */
async function supervisorOf(client: Client, userId: string): Promise<{ name: string; branchId: string | null; role: string | null }> {
  const { data, error } = await client.auth.admin.getUserById(userId);
  if (error || !data.user) throw new WalletStoreError("supervisor", error?.code);
  const branch = (data.user.app_metadata as Record<string, unknown> | undefined)?.branch_id;
  return {
    name: accountLabel(data.user),
    branchId: typeof branch === "string" ? branch : null,
    role: resolveRoleFromAppMetadata(data.user.app_metadata),
  };
}

/** Records one bank text for this supervisor (forwarded or pasted). */
async function recordText(client: Client, userId: string, link: BankLink | null, text: string, via: "bank_sms" | "pasted"): Promise<TextResult> {
  const normalized = normalizeSms(text);
  const now = Date.now();
  const parsed = parseBankSms(normalized, link ? linkedEndings(link) : [], now);
  if (parsed.kind !== "transaction") {
    await logMessage(client, userId, via, parsed.kind, null, normalized);
    return { outcome: parsed.kind, number: null };
  }
  const supervisor = await supervisorOf(client, userId);
  const { data, error } = await client.from("supervisor_wallet_entries").insert({
    user_id: userId,
    branch_id: supervisor.branchId,
    direction: parsed.direction,
    amount_sar: parsed.amount,
    occurred_at: parsed.occurredAt ?? new Date(now).toISOString(),
    origin: via,
    dedupe_key: `sms:${sha256(normalized)}`,
    bank_reference: parsed.reference,
    counterparty: parsed.counterparty?.slice(0, 200) ?? null,
    message_text: normalized,
  }).select("id,number").single();
  if (error) {
    if (error.code === "23505") {
      await logMessage(client, userId, via, "duplicate", null, null);
      return { outcome: "duplicate", number: null };
    }
    throw new WalletStoreError("textInsert", error.code);
  }
  const entry = data as { id: string; number: number | string };
  await logMessage(client, userId, via, "recorded", entry.id, null);
  await notify(client, { kind: parsed.direction, entryId: entry.id, number: num(entry.number), amount: parsed.amount, supervisorId: userId, supervisorName: supervisor.name });
  return { outcome: "recorded", number: num(entry.number) };
}

/**
 * A text arriving at a private bank text address. Unknown token: null (the route answers 404 without
 * saying more). Over the hourly limit: "limited".
 */
export async function receiveBankText(token: string, text: string): Promise<TextResult | "limited" | null> {
  if (!/^[A-Za-z0-9_-]{40,64}$/.test(token)) return null;
  const client = createSupabaseAdminClient();
  const { data, error } = await client.from("supervisor_bank_links").select("user_id,bank_name,account_last4,card_last4,linked_at,last_message_at").eq("token_hash", sha256(token)).maybeSingle();
  if (error) throw new WalletStoreError("token", error.code);
  if (!data) return null;
  const row = data as LinkRow;
  const since = new Date(Date.now() - 3_600_000).toISOString();
  const recent = await client.from("supervisor_bank_messages").select("id", { count: "exact", head: true }).eq("user_id", row.user_id).gte("received_at", since);
  if (recent.error) throw new WalletStoreError("rate", recent.error.code);
  if ((recent.count ?? 0) >= MESSAGES_PER_HOUR) return "limited";
  const touched = await client.from("supervisor_bank_links").update({ last_message_at: new Date().toISOString() }).eq("user_id", row.user_id);
  if (touched.error) reportWalletError("touch", new WalletStoreError("touch", touched.error.code));
  return recordText(client, row.user_id, toLink(row), text, "bank_sms");
}

/** A bank text the supervisor pasted on their page. */
export async function pasteBankText(userId: string, text: string): Promise<TextResult> {
  const client = createSupabaseAdminClient();
  const link = await readLink(client, userId);
  return recordText(client, userId, link, text, "pasted");
}

// ── Notifications ───────────────────────────────────────────────────────────

type Notice = Readonly<{ kind: "in" | "out" | "reversed"; entryId: string; number: number; amount: string; supervisorId: string; supervisorName: string }>;

/**
 * Money in, money out, and a reversal are urgent notifications (stronger tone and a pop-up, user
 * request "heard by him and by the Admin") for the supervisor and every Admin. The title is a key and
 * the body the figures; the feed writes the sentence in the reader's language. A failed notification
 * never undoes the entry.
 */
async function notify(client: Client, notice: Notice) {
  try {
    const admins = await loadAccounts(client, { roles: ["admin"] });
    const recipients = [...new Set([notice.supervisorId, ...admins.map((admin) => admin.id)])];
    const body = JSON.stringify({ amount: notice.amount, name: notice.supervisorName, number: notice.number });
    const { error } = await client.from("notifications").insert(recipients.map((recipient) => ({
      recipient_id: recipient,
      category: "finance",
      priority: "urgent",
      title: `wallet:${notice.kind}`,
      body,
      entity_type: "wallet_entry",
      entity_id: notice.entryId,
    })));
    if (error) throw new WalletStoreError("notify", error.code);
  } catch (error) {
    reportWalletError("notify", error);
  }
}

// ── Reads ───────────────────────────────────────────────────────────────────

type EntryRow = {
  id: string; number: number | string; user_id: string; branch_id: string | null; direction: "in" | "out"; amount_sar: number | string;
  occurred_at: string; origin: WalletEntry["origin"]; bank_reference: string | null; counterparty: string | null; message_text: string | null;
  category: WalletCategory | null; maintenance_card_id: string | null; description: string | null; invoice_path: string | null;
  reversed_at: string | null; reversed_by: string | null; reverse_reason: string | null; created_at: string;
  card: { card_number: number | string; vehicle: { plate_number: string } | null } | null;
  branch: { name: string } | null;
};
const ENTRY_COLUMNS = "id,number,user_id,branch_id,direction,amount_sar,occurred_at,origin,bank_reference,counterparty,message_text,category,maintenance_card_id,description,invoice_path,reversed_at,reversed_by,reverse_reason,created_at,card:maintenance_cards(card_number,vehicle:vehicles(plate_number)),branch:branches(name)";

async function namesOf(client: Client, ids: readonly string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const users = await loadAccounts(client, { ids: unique }).catch((error: { code?: string }) => { throw new WalletStoreError("names", error.code); });
  return new Map(users.map((user) => [user.id, accountLabel(user)]));
}

async function toEntries(client: Client, rows: readonly EntryRow[], names?: Map<string, string>): Promise<WalletEntry[]> {
  const missing = rows.flatMap((row) => [row.user_id, ...(row.reversed_by ? [row.reversed_by] : [])]).filter((id) => !names?.has(id));
  const more = await namesOf(client, missing);
  const nameOf = (id: string) => names?.get(id) ?? more.get(id) ?? "—";
  const paths = rows.flatMap((row) => (row.invoice_path ? [row.invoice_path] : []));
  const signed = paths.length ? await client.storage.from(BUCKET).createSignedUrls(paths, SIGNED_URL_SECONDS) : { data: [] as { path: string | null; signedUrl: string }[], error: null };
  if (signed.error) reportWalletError("sign", signed.error);
  const urls = new Map((signed.data ?? []).flatMap((item) => (item.path && item.signedUrl ? [[item.path, item.signedUrl] as const] : [])));
  return rows.map((row) => ({
    id: row.id,
    number: num(row.number),
    userId: row.user_id,
    supervisor: nameOf(row.user_id),
    branchName: row.branch?.name ?? null,
    direction: row.direction,
    amount: num(row.amount_sar),
    occurredAt: row.occurred_at,
    origin: row.origin,
    reference: row.bank_reference,
    counterparty: row.counterparty,
    messageText: row.message_text,
    category: row.category,
    card: row.maintenance_card_id && row.card ? { id: row.maintenance_card_id, number: num(row.card.card_number), plate: row.card.vehicle?.plate_number ?? null } : null,
    description: row.description,
    invoiceUrl: row.invoice_path ? urls.get(row.invoice_path) ?? null : null,
    hasInvoice: row.invoice_path !== null,
    reversed: row.reversed_at && row.reversed_by ? { at: row.reversed_at, by: nameOf(row.reversed_by), reason: row.reverse_reason ?? "" } : null,
    createdAt: row.created_at,
  }));
}

export type EntryFilters = Readonly<{ userId: string | null; month: string | null; open?: boolean }>;
export type EntryPage = Readonly<{ items: WalletEntry[]; hasMore: boolean }>;

/** [from, to) of a YYYY-MM month in Riyadh time, as ISO instants. */
export function monthRange(month: string): { from: string; to: string } {
  const [year, m] = month.split("-").map(Number);
  const next = m === 12 ? `${year + 1}-01` : `${year}-${String(m + 1).padStart(2, "0")}`;
  return { from: new Date(`${month}-01T00:00:00+03:00`).toISOString(), to: new Date(`${next}-01T00:00:00+03:00`).toISOString() };
}

/** A page of entries, newest number first, after entry `after` (its number). */
export async function loadEntries(filters: EntryFilters, after: number | null, names?: Map<string, string>): Promise<EntryPage> {
  const client = createSupabaseAdminClient();
  let query = client.from("supervisor_wallet_entries").select(ENTRY_COLUMNS);
  if (filters.userId) query = query.eq("user_id", filters.userId);
  if (filters.month) {
    const range = monthRange(filters.month);
    query = query.gte("occurred_at", range.from).lt("occurred_at", range.to);
  }
  if (filters.open) query = query.eq("direction", "out").is("reversed_at", null).or("category.is.null,invoice_path.is.null");
  if (after !== null) query = query.lt("number", after);
  const { data, error } = await query.order("number", { ascending: false }).limit(ENTRY_PAGE_SIZE + 1);
  if (error) throw new WalletStoreError("entries", error.code);
  const rows = (data ?? []) as unknown as EntryRow[];
  return { items: await toEntries(client, rows.slice(0, ENTRY_PAGE_SIZE), names), hasMore: rows.length > ENTRY_PAGE_SIZE };
}

type TotalsRow = Record<string, number | string | null> & { user_id: string };

function toTotals(row: TotalsRow | undefined): WalletTotals {
  if (!row) return EMPTY_TOTALS;
  const received = num(row.received);
  const spent = num(row.spent);
  return {
    received, spent, balance: Math.round((received - spent) * 100) / 100,
    spentCards: num(row.spent_cards), spentParts: num(row.spent_parts), spentOther: num(row.spent_other), spentUnclassified: num(row.spent_unclassified),
    entries: num(row.entries), needsInvoice: num(row.needs_invoice), reversed: num(row.reversed),
    lastAt: typeof row.last_at === "string" ? row.last_at : null,
  };
}

async function totalsBy(client: Client, range: { from: string; to: string } | null, userId: string | null): Promise<Map<string, WalletTotals>> {
  const { data, error } = await client.rpc("supervisor_wallet_totals", { p_from: range?.from ?? null, p_to: range?.to ?? null, p_user: userId });
  if (error) throw new WalletStoreError("totals", error.code);
  return new Map(((data ?? []) as TotalsRow[]).map((row) => [row.user_id, toTotals(row)]));
}

export type CardChoice = Readonly<{ id: string; number: number; plate: string; title: string }>;

export type OwnAccountData = Readonly<{
  link: BankLink | null;
  totals: WalletTotals;
  /** Spending still waiting for its purpose or invoice (all of them, newest first). */
  open: WalletEntry[];
  entries: EntryPage;
  messages: BankMessage[];
  cards: CardChoice[];
}>;

/** The supervisor's own account page. */
export async function loadOwnAccount(userId: string): Promise<OwnAccountData> {
  const client = createSupabaseAdminClient();
  const [link, totals, open, entries, messages, cards] = await Promise.all([
    readLink(client, userId),
    totalsBy(client, null, userId),
    loadEntries({ userId, month: null, open: true }, null),
    loadEntries({ userId, month: null }, null),
    client.from("supervisor_bank_messages").select("id,received_at,via,outcome,body,entry:supervisor_wallet_entries(number)").eq("user_id", userId).order("received_at", { ascending: false }).limit(10),
    listCards(client, { id: userId, unrestricted: false }, { limit: 300 }),
  ]);
  if (messages.error) throw new WalletStoreError("messages", messages.error.code);
  type MessageRow = { id: string; received_at: string; via: "bank_sms" | "pasted"; outcome: BankMessageOutcome; body: string | null; entry: { number: number | string } | null };
  return {
    link,
    totals: totals.get(userId) ?? EMPTY_TOTALS,
    open: open.items,
    entries,
    messages: ((messages.data ?? []) as unknown as MessageRow[]).map((row) => ({ id: row.id, receivedAt: row.received_at, via: row.via, outcome: row.outcome, entryNumber: row.entry ? num(row.entry.number) : null, body: row.body })),
    cards: cards.filter((card) => card.closedAt === null).map((card) => ({ id: card.id, number: card.number, plate: card.plate, title: card.title })),
  };
}

export type SupervisorAccountRow = Readonly<{
  userId: string;
  name: string;
  branchName: string | null;
  linked: Readonly<{ bankName: string; accountLast4: string; lastMessageAt: string | null }> | null;
  totals: WalletTotals;
  month: WalletTotals;
}>;

export type AccountsReviewData = Readonly<{
  rows: SupervisorAccountRow[];
  all: WalletTotals;
  monthAll: WalletTotals;
  monthKey: string;
  entries: EntryPage;
  filters: EntryFilters;
}>;

function sumTotals(list: readonly WalletTotals[]): WalletTotals {
  const add = (pick: (row: WalletTotals) => number) => Math.round(list.reduce((total, row) => total + pick(row), 0) * 100) / 100;
  const lastAt = list.map((row) => row.lastAt).filter((at): at is string => at !== null).sort().at(-1) ?? null;
  return {
    received: add((row) => row.received), spent: add((row) => row.spent), balance: add((row) => row.balance),
    spentCards: add((row) => row.spentCards), spentParts: add((row) => row.spentParts), spentOther: add((row) => row.spentOther), spentUnclassified: add((row) => row.spentUnclassified),
    entries: add((row) => row.entries), needsInvoice: add((row) => row.needsInvoice), reversed: add((row) => row.reversed), lastAt,
  };
}

/**
 * Every Maintenance Supervisor's account for the Admin: all-time and month totals, link state, and
 * the entries (filtered by supervisor and month). Callers authorize `wallet:review`.
 */
export async function loadAccountsReview(monthKey: string, filters: EntryFilters): Promise<AccountsReviewData> {
  const client = createSupabaseAdminClient();
  const [supervisors, links, totals, month, branches] = await Promise.all([
    loadAccounts(client, { roles: ["supervisor"] }).catch((error: { code?: string }) => { throw new WalletStoreError("supervisors", error.code); }),
    client.from("supervisor_bank_links").select("user_id,bank_name,account_last4,last_message_at"),
    totalsBy(client, null, null),
    totalsBy(client, monthRange(monthKey), null),
    client.from("branches").select("id,name"),
  ]);
  if (links.error) throw new WalletStoreError("links", links.error.code);
  if (branches.error) throw new WalletStoreError("branches", branches.error.code);
  const linkBy = new Map(((links.data ?? []) as { user_id: string; bank_name: string; account_last4: string; last_message_at: string | null }[]).map((row) => [row.user_id, row]));
  const branchName = new Map(((branches.data ?? []) as { id: string; name: string }[]).map((row) => [row.id, row.name]));
  const names = new Map(supervisors.map((user) => [user.id, accountLabel(user)]));
  // Supervisors, plus anyone else with entries (a former supervisor keeps their history).
  const ids = [...new Set([...supervisors.map((user) => user.id), ...totals.keys()])];
  const extra = await namesOf(client, ids.filter((id) => !names.has(id)));
  for (const [id, name] of extra) names.set(id, name);
  const branchOf = new Map(supervisors.map((user) => [user.id, typeof user.app_metadata.branch_id === "string" ? user.app_metadata.branch_id : null]));
  const rows: SupervisorAccountRow[] = ids.map((id) => {
    const link = linkBy.get(id);
    const branch = branchOf.get(id);
    return {
      userId: id,
      name: names.get(id) ?? "—",
      branchName: branch ? branchName.get(branch) ?? null : null,
      linked: link ? { bankName: link.bank_name, accountLast4: link.account_last4, lastMessageAt: link.last_message_at } : null,
      totals: totals.get(id) ?? EMPTY_TOTALS,
      month: month.get(id) ?? EMPTY_TOTALS,
    };
  }).sort((a, b) => b.totals.entries - a.totals.entries || a.name.localeCompare(b.name, "ar"));
  return {
    rows,
    all: sumTotals(rows.map((row) => row.totals)),
    monthAll: sumTotals(rows.map((row) => row.month)),
    monthKey,
    entries: await loadEntries(filters, null, names),
    filters,
  };
}

// ── Writes ──────────────────────────────────────────────────────────────────

type WriteResult = { ok: true; number: number } | { ok: false; error: WalletError };

async function uploadInvoice(client: Client, userId: string, bytes: Uint8Array): Promise<{ ok: true; path: string } | { ok: false; error: WalletError }> {
  if (bytes.byteLength > PHOTO_MAX_BYTES) return { ok: false, error: "tooLarge" };
  const type = detectStoredImage(bytes);
  if (!type) return { ok: false, error: "invalidFile" };
  const path = `${userId}/${fileKey()}.${type.extension}`;
  const failed = await putFile(client, BUCKET, path, bytes, type.contentType);
  if (failed) throw new WalletStoreError("upload", failed);
  return { ok: true, path };
}

async function removeInvoice(client: Client, path: string | null) {
  if (!path) return;
  const { error } = await client.storage.from(BUCKET).remove([path]);
  if (error) reportWalletError("removeInvoice", error);
}

/** The card must be in the supervisor's scope (their own branch). */
async function checkCard(client: Client, userId: string, cardId: string | null): Promise<WalletError | null> {
  if (!cardId) return null;
  return (await cardInScope(client, { id: userId, unrestricted: false }, cardId)) ? null : "cardNotFound";
}

/**
 * The purpose and invoice photo of one of the supervisor's own spending entries (an entry from a bank
 * text, or correcting a cash entry). A photo is required unless the entry already has one; a new
 * photo replaces the old. Spare parts may be added to the branch inventory at the same time.
 */
export async function classifyEntry(userId: string, branchId: string | null, entryId: string, input: ClassifyInput, invoice: Uint8Array | null): Promise<WriteResult> {
  const client = createSupabaseAdminClient();
  const { data, error } = await client.from("supervisor_wallet_entries").select("id,number,user_id,direction,amount_sar,invoice_path,reversed_at,category").eq("id", entryId).maybeSingle();
  if (error) throw new WalletStoreError("classifyRead", error.code);
  const row = data as { id: string; number: number | string; user_id: string; direction: "in" | "out"; amount_sar: number | string; invoice_path: string | null; reversed_at: string | null; category: WalletCategory | null } | null;
  if (!row || row.user_id !== userId) return { ok: false, error: "notFound" };
  if (row.direction !== "out") return { ok: false, error: "notSpending" };
  if (row.reversed_at) return { ok: false, error: "reversed" };
  if (!invoice && !row.invoice_path) return { ok: false, error: "invoiceRequired" };
  if (input.parts && !branchId) return { ok: false, error: "noBranch" };
  const cardError = await checkCard(client, userId, input.cardId);
  if (cardError) return { ok: false, error: cardError };

  const uploaded = invoice ? await uploadInvoice(client, userId, invoice) : null;
  if (uploaded && !uploaded.ok) return uploaded;
  const update = await client.from("supervisor_wallet_entries").update({
    category: input.category,
    maintenance_card_id: input.cardId,
    description: input.description,
    invoice_path: uploaded?.path ?? row.invoice_path,
  }).eq("id", entryId).is("reversed_at", null).select("id");
  if (update.error || (update.data ?? []).length === 0) {
    if (uploaded) await takeBackFile(client, BUCKET, uploaded.path);
    if (update.error?.message?.includes("suc:already_reversed") || (!update.error && (update.data ?? []).length === 0)) return { ok: false, error: "reversed" };
    throw new WalletStoreError("classify", update.error?.code);
  }
  if (uploaded && uploaded.path !== row.invoice_path) await removeInvoice(client, row.invoice_path);
  if (input.parts && branchId) {
    // The parts are part of the same purchase; a failure here is reported, the entry stays classified.
    const added = await addPartsFromSpending(client, { actorId: userId, branchId, entryId, amount: num(row.amount_sar), parts: input.parts })
      .catch((partsError: unknown) => { reportWalletError("parts", partsError); return false; });
    if (!added) return { ok: false, error: "invalidItem" };
  }
  return { ok: true, number: num(row.number) };
}

/** Cash spending recorded by hand, with its invoice photo (required). A retried request returns the entry already recorded. */
export async function recordManualSpending(userId: string, branchId: string | null, input: ManualInput, invoice: Uint8Array): Promise<WriteResult> {
  const client = createSupabaseAdminClient();
  const dedupe = `manual:${input.requestId}`;
  const existing = await client.from("supervisor_wallet_entries").select("id,number").eq("user_id", userId).eq("dedupe_key", dedupe).maybeSingle();
  if (existing.error) throw new WalletStoreError("manualExisting", existing.error.code);
  if (existing.data) {
    const earlier = existing.data as { id: string; number: number | string };
    // From a device: the earlier request may have stopped before the parts reached the inventory (once only, by their request id).
    if (syncContext()?.replay && input.parts && branchId) {
      const added = await addPartsFromSpending(client, { actorId: userId, branchId, entryId: earlier.id, amount: Number(input.amount), parts: input.parts });
      if (!added) return { ok: false, error: "invalidItem" };
    }
    return { ok: true, number: num(earlier.number) };
  }
  if (input.parts && !branchId) return { ok: false, error: "noBranch" };
  const cardError = await checkCard(client, userId, input.cardId);
  if (cardError) return { ok: false, error: cardError };
  const uploaded = await uploadInvoice(client, userId, invoice);
  if (!uploaded.ok) return uploaded;
  const supervisor = await supervisorOf(client, userId);
  const { data, error } = await client.from("supervisor_wallet_entries").insert({
    user_id: userId,
    branch_id: branchId,
    direction: "out",
    amount_sar: input.amount,
    occurred_at: input.occurredAt,
    origin: "manual",
    dedupe_key: dedupe,
    category: input.category,
    maintenance_card_id: input.cardId,
    description: input.description,
    invoice_path: uploaded.path,
  }).select("id,number").single();
  if (error || !data) {
    await takeBackFile(client, BUCKET, uploaded.path);
    if (error?.code === "23505") {
      const again = await client.from("supervisor_wallet_entries").select("number").eq("user_id", userId).eq("dedupe_key", dedupe).maybeSingle();
      if (again.data) return { ok: true, number: num((again.data as { number: number | string }).number) };
    }
    if (error?.message?.includes("suc:future_date")) return { ok: false, error: "invalidDate" };
    throw new WalletStoreError("manual", error?.code);
  }
  const entry = data as { id: string; number: number | string };
  await notify(client, { kind: "out", entryId: entry.id, number: num(entry.number), amount: input.amount, supervisorId: userId, supervisorName: supervisor.name });
  if (input.parts && branchId) {
    const added = await addPartsFromSpending(client, { actorId: userId, branchId, entryId: entry.id, amount: Number(input.amount), parts: input.parts })
      .catch((partsError: unknown) => { reportWalletError("parts", partsError); return false; });
    if (!added) return { ok: false, error: "invalidItem" };
  }
  return { ok: true, number: num(entry.number) };
}

/** The Admin reverses an entry with a reason: it stays listed, out of every total (and off its card's paid amount). */
export async function reverseEntry(adminId: string, entryId: string, reason: string): Promise<WriteResult> {
  const client = createSupabaseAdminClient();
  const { data, error } = await client.from("supervisor_wallet_entries").select("id,number,user_id,amount_sar,reversed_at").eq("id", entryId).maybeSingle();
  if (error) throw new WalletStoreError("reverseRead", error.code);
  const row = data as { id: string; number: number | string; user_id: string; amount_sar: number | string; reversed_at: string | null } | null;
  if (!row) return { ok: false, error: "notFound" };
  if (row.reversed_at) return { ok: false, error: "alreadyReversed" };
  const update = await client.from("supervisor_wallet_entries").update({ reversed_at: new Date().toISOString(), reversed_by: adminId, reverse_reason: reason })
    .eq("id", entryId).is("reversed_at", null).select("id");
  if (update.error) {
    if (update.error.message?.includes("suc:already_reversed")) return { ok: false, error: "alreadyReversed" };
    throw new WalletStoreError("reverse", update.error.code);
  }
  if ((update.data ?? []).length === 0) return { ok: false, error: "alreadyReversed" };
  const supervisor = await supervisorOf(client, row.user_id).catch(() => ({ name: "—" }));
  await notify(client, { kind: "reversed", entryId: row.id, number: num(row.number), amount: num(row.amount_sar).toFixed(2), supervisorId: row.user_id, supervisorName: supervisor.name });
  return { ok: true, number: num(row.number) };
}
