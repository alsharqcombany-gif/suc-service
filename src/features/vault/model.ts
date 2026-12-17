/**
 * Vault (الخزنة): the organization's money ledger (Admin and Developer,
 * `vault:manage`). User decisions 2026-12-12: deposits, expenses, and
 * allocations to an employee or a branch, each with its source, purpose, date,
 * amount and the account that recorded it; an allocation is deducted from the
 * balance at once; append-only, mistakes corrected by a reversal entry; an
 * expense may be linked to a maintenance card, whose paid total then follows.
 * Schema and the balance rule: migration 20261212120000.
 */

export const VAULT_KINDS = ["deposit", "expense", "allocation", "reversal"] as const;
export type VaultKind = (typeof VAULT_KINDS)[number];
/** Kinds a person records directly; reversals are made from an existing transaction. */
export const RECORDABLE_KINDS = ["deposit", "expense", "allocation"] as const;
export type RecordableKind = (typeof RECORDABLE_KINDS)[number];
export type VaultDirection = "in" | "out";
export type RecipientType = "user" | "branch";

export const AMOUNT_MAX = 100_000_000;
export const SOURCE_MIN = 2;
export const SOURCE_MAX = 200;
export const PURPOSE_MIN = 2;
export const PURPOSE_MAX = 1000;
export const REFERENCE_MAX = 100;
export const EARLIEST_DATE = "2000-01-01";
/** History rows per page (newest first; "Load more" reads the next page, 2026-12-17). */
export const HISTORY_PAGE_SIZE = 25;

export type VaultError =
  | "invalidKind" | "invalidAmount" | "invalidDate" | "futureDate" | "invalidSource" | "invalidPurpose" | "invalidReference"
  | "invalidRecipient" | "recipientNotFound" | "invalidCard" | "cardNotFound"
  | "insufficientBalance" | "alreadyReversed" | "reversalOfReversal" | "notFound"
  | "forbidden" | "failed";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAUDI_OFFSET_MS = 3 * 3_600_000;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

export function isRecordableKind(value: unknown): value is RecordableKind {
  return (RECORDABLE_KINDS as readonly unknown[]).includes(value);
}

export function isVaultKind(value: unknown): value is VaultKind {
  return (VAULT_KINDS as readonly unknown[]).includes(value);
}

/** Today's calendar date in Riyadh (UTC+3, no DST), as YYYY-MM-DD. */
export function riyadhToday(now: number = Date.now()): string {
  return new Date(now + SAUDI_OFFSET_MS).toISOString().slice(0, 10);
}

/** Trimmed text with inner runs of spaces collapsed; null when outside [min, max]. */
function parseText(value: unknown, min: number, max: number): string | null {
  const text = (typeof value === "string" ? value.trim() : "").replace(/[ \t]+/g, " ");
  return text.length < min || text.length > max ? null : text;
}

/**
 * An amount in SAR: a positive decimal with at most two decimal places, at
 * most 100,000,000. Accepts Arabic-Indic digits and the Arabic decimal
 * separator; thousands separators are not accepted (ambiguous). Returned as a
 * fixed two-decimal string so no floating-point value reaches the database.
 */
export function parseAmount(value: unknown): string | null {
  const raw = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : "";
  const ascii = raw
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/[٫]/g, ".");
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(ascii);
  if (!match) return null;
  const whole = match[1].replace(/^0+(?=\d)/, "");
  const cents = (match[2] ?? "").padEnd(2, "0");
  const minorUnits = BigInt(whole) * BigInt(100) + BigInt(cents);
  if (minorUnits <= BigInt(0) || minorUnits > BigInt(AMOUNT_MAX) * BigInt(100)) return null;
  return `${whole}.${cents}`;
}

/** A calendar date YYYY-MM-DD between 2000-01-01 and today in Riyadh. */
export function parseDate(value: unknown, now: number = Date.now()): { ok: true; value: string } | { ok: false; error: "invalidDate" | "futureDate" } {
  const text = typeof value === "string" ? value.trim() : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return { ok: false, error: "invalidDate" };
  const parsed = new Date(`${text}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text || text < EARLIEST_DATE) return { ok: false, error: "invalidDate" };
  if (text > riyadhToday(now)) return { ok: false, error: "futureDate" };
  return { ok: true, value: text };
}

/** "MC-1001", "mc 1001", or "1001" → 1001; null when empty or not a card number. */
export function parseCardNumber(value: unknown): number | null | "invalid" {
  const text = typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";
  if (!text) return null;
  const match = /^(?:mc[\s-]*)?(\d{1,12})$/i.exec(text);
  if (!match) return "invalid";
  const number = Number(match[1]);
  return Number.isSafeInteger(number) && number > 0 ? number : "invalid";
}

export type VaultInput = Readonly<{
  requestId: string;
  kind: RecordableKind;
  /** Fixed two-decimal string, e.g. "1500.00". */
  amount: string;
  occurredOn: string;
  source: string;
  purpose: string;
  reference: string | null;
  recipient: Readonly<{ type: RecipientType; id: string }> | null;
  cardNumber: number | null;
}>;

/** Validates the "record transaction" form; whether the recipient and the card exist is checked by the server. */
export function parseVaultInput(raw: Readonly<Record<string, unknown>>, now: number = Date.now()): { ok: true; value: VaultInput } | { ok: false; error: VaultError } {
  if (!isUuid(raw.requestId)) return { ok: false, error: "failed" };
  if (!isRecordableKind(raw.kind)) return { ok: false, error: "invalidKind" };
  const kind = raw.kind;
  const amount = parseAmount(raw.amount);
  if (amount === null) return { ok: false, error: "invalidAmount" };
  const date = parseDate(raw.occurredOn, now);
  if (!date.ok) return date;
  const source = parseText(raw.source, SOURCE_MIN, SOURCE_MAX);
  if (source === null) return { ok: false, error: "invalidSource" };
  const purpose = parseText(raw.purpose, PURPOSE_MIN, PURPOSE_MAX);
  if (purpose === null) return { ok: false, error: "invalidPurpose" };
  const referenceRaw = typeof raw.reference === "string" ? raw.reference.trim() : "";
  const reference = referenceRaw ? parseText(referenceRaw, 1, REFERENCE_MAX) : null;
  if (referenceRaw && reference === null) return { ok: false, error: "invalidReference" };

  let recipient: VaultInput["recipient"] = null;
  if (kind === "allocation") {
    const type = raw.recipientType;
    if ((type !== "user" && type !== "branch") || !isUuid(raw.recipientId)) return { ok: false, error: "invalidRecipient" };
    recipient = { type, id: raw.recipientId.toLowerCase() };
  }

  let cardNumber: number | null = null;
  if (kind === "expense") {
    const card = parseCardNumber(raw.cardNumber);
    if (card === "invalid") return { ok: false, error: "invalidCard" };
    cardNumber = card;
  }

  return { ok: true, value: { requestId: raw.requestId.toLowerCase(), kind, amount, occurredOn: date.value, source, purpose, reference, recipient, cardNumber } };
}

export type ReversalInput = Readonly<{ requestId: string; transactionId: string; reason: string }>;

/** Validates a reversal: the original transaction and the reason (stored as the reversal's purpose). */
export function parseReversalInput(raw: Readonly<Record<string, unknown>>): { ok: true; value: ReversalInput } | { ok: false; error: VaultError } {
  if (!isUuid(raw.requestId)) return { ok: false, error: "failed" };
  if (!isUuid(raw.transactionId)) return { ok: false, error: "notFound" };
  const reason = parseText(raw.reason, PURPOSE_MIN, PURPOSE_MAX);
  if (reason === null) return { ok: false, error: "invalidPurpose" };
  return { ok: true, value: { requestId: raw.requestId.toLowerCase(), transactionId: raw.transactionId.toLowerCase(), reason } };
}

const DB_ERRORS: Readonly<Record<string, VaultError>> = {
  insufficient_balance: "insufficientBalance",
  already_reversed: "alreadyReversed",
  reversal_of_reversal: "reversalOfReversal",
  future_date: "futureDate",
  not_found: "notFound",
  card_not_found: "cardNotFound",
};

/** Maps a database error message ("suc:<code>") to a Vault error; null for anything else. */
export function vaultErrorFromDb(message: string | null | undefined): VaultError | null {
  const code = /suc:([a-z_]+)/.exec(message ?? "")?.[1];
  return code ? DB_ERRORS[code] ?? null : null;
}

export type VaultTransaction = Readonly<{
  id: string;
  number: number;
  kind: VaultKind;
  /** For a reversal, the kind of the transaction it reverses. */
  reversedKind: RecordableKind | null;
  direction: VaultDirection;
  amount: number;
  occurredOn: string;
  source: string;
  purpose: string;
  reference: string | null;
  recipient: Readonly<{ type: RecipientType; id: string; name: string }> | null;
  card: Readonly<{ id: string; number: number }> | null;
  /** For a reversal: the number of the transaction it reverses. */
  reversesNumber: number | null;
  /** For a reversed transaction: the number of its reversal. */
  reversedByNumber: number | null;
  balanceAfter: number;
  recordedBy: string;
  createdAt: string;
}>;

export type VaultSummary = Readonly<{
  balance: number;
  deposits: number;
  expenses: number;
  allocations: number;
  transactions: number;
  reversals: number;
  lastRecordedAt: string | null;
}>;

export type AllocationTotal = Readonly<{ type: RecipientType; id: string; name: string; amount: number; allocations: number; lastOccurredOn: string }>;

export function transactionCode(number: number): string {
  return `VT-${number}`;
}

/** Signed amount as it affects the balance. */
export function signedAmount(transaction: Pick<VaultTransaction, "direction" | "amount">): number {
  return transaction.direction === "in" ? transaction.amount : -transaction.amount;
}

/** A transaction can be reversed once, and a reversal never. */
export function canReverse(transaction: Pick<VaultTransaction, "kind" | "reversedByNumber">): boolean {
  return transaction.kind !== "reversal" && transaction.reversedByNumber === null;
}

/** History filter from the URL: a kind, or every kind. */
export function parseKindFilter(value: unknown): VaultKind | null {
  return isVaultKind(value) ? value : null;
}

/** Month filter from the URL (YYYY-MM, 2000-01 … current month in Riyadh); null = all months. */
export function parseMonthFilter(value: unknown, now: number = Date.now()): string | null {
  if (typeof value !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) return null;
  return value >= "2000-01" && value <= riyadhToday(now).slice(0, 7) ? value : null;
}

/** First and last calendar day of a YYYY-MM month. */
export function monthBounds(month: string): { from: string; to: string } {
  const [year, monthNumber] = month.split("-").map(Number);
  const last = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
}
