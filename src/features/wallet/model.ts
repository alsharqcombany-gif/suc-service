/**
 * Maintenance Supervisor bank account (حسابي البنكي, user request 2026-12-22). The supervisor links
 * their bank account; texts from the bank (forwarded by the phone or pasted) record money in and out
 * at once. Spending takes an invoice photo and a purpose (a maintenance card, spare parts, other);
 * cash spending is recorded by hand. The Admin hears every movement and may reverse an entry.
 * Schema: migration 20261222200000.
 */

import { isInventoryUnit } from "../inventory/model";

export const WALLET_CATEGORIES = ["maintenance_card", "spare_parts", "other"] as const;
export type WalletCategory = (typeof WALLET_CATEGORIES)[number];
export type WalletDirection = "in" | "out";
export type WalletOrigin = "bank_sms" | "pasted" | "manual";
export type BankMessageOutcome = "recorded" | "duplicate" | "ignored" | "unreadable";

export const BANK_NAME_MAX = 80;
export const DESCRIPTION_MAX = 1000;
export const REASON_MAX = 1000;
/** Bank texts one link may send per hour (a forwarder loop or a leaked address cannot flood the account). */
export const MESSAGES_PER_HOUR = 60;
/** Entries per page on the account pages (newest first). */
export const ENTRY_PAGE_SIZE = 25;

export type WalletError =
  | "invalidBank" | "invalidLast4" | "invalidAmount" | "invalidDate" | "invalidCategory" | "invalidDescription"
  | "invalidCard" | "cardNotFound" | "invoiceRequired" | "invalidFile" | "tooLarge" | "invalidReason" | "invalidMessage"
  | "notLinked" | "notFound" | "alreadyReversed" | "reversed" | "notSpending" | "duplicate" | "unreadable" | "ignored"
  | "invalidItem" | "invalidQuantity" | "noBranch" | "forbidden" | "failed";

export type WalletEntry = Readonly<{
  id: string;
  number: number;
  userId: string;
  supervisor: string;
  branchName: string | null;
  direction: WalletDirection;
  amount: number;
  occurredAt: string;
  origin: WalletOrigin;
  reference: string | null;
  counterparty: string | null;
  messageText: string | null;
  category: WalletCategory | null;
  card: Readonly<{ id: string; number: number; plate: string | null }> | null;
  description: string | null;
  /** Signed address of the invoice photo (1 hour), or null. */
  invoiceUrl: string | null;
  hasInvoice: boolean;
  reversed: Readonly<{ at: string; by: string; reason: string }> | null;
  createdAt: string;
}>;

export type WalletTotals = Readonly<{
  received: number;
  spent: number;
  balance: number;
  spentCards: number;
  spentParts: number;
  spentOther: number;
  spentUnclassified: number;
  entries: number;
  needsInvoice: number;
  reversed: number;
  lastAt: string | null;
}>;

export const EMPTY_TOTALS: WalletTotals = {
  received: 0, spent: 0, balance: 0, spentCards: 0, spentParts: 0, spentOther: 0, spentUnclassified: 0, entries: 0, needsInvoice: 0, reversed: 0, lastAt: null,
};

export type BankLink = Readonly<{ bankName: string; accountLast4: string; cardLast4: string | null; linkedAt: string; lastMessageAt: string | null }>;

export type BankMessage = Readonly<{ id: string; receivedAt: string; via: "bank_sms" | "pasted"; outcome: BankMessageOutcome; entryNumber: number | null; body: string | null }>;

/** "SA-1001": an account entry's code. */
export function entryCode(number: number): string {
  return `SA-${number}`;
}

/** Spending still waiting for its purpose or invoice photo (never a reversed entry). */
export function needsInvoice(entry: Pick<WalletEntry, "direction" | "category" | "hasInvoice" | "reversed">): boolean {
  return entry.direction === "out" && entry.reversed === null && (entry.category === null || !entry.hasInvoice);
}

export function isWalletCategory(value: unknown): value is WalletCategory {
  return (WALLET_CATEGORIES as readonly unknown[]).includes(value);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

function asciiDigits(value: string): string {
  return value.replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0));
}

/** Trimmed text with inner runs of spaces collapsed; null when outside [min, max]. */
export function parseText(value: unknown, min: number, max: number): string | null {
  const text = (typeof value === "string" ? value.trim() : "").replace(/[ \t]+/g, " ");
  return text.length < min || text.length > max ? null : text;
}

/** Four digits (Arabic-Indic accepted); null otherwise. */
export function parseLast4(value: unknown): string | null {
  const digits = asciiDigits(typeof value === "string" ? value.trim() : "");
  return /^\d{4}$/.test(digits) ? digits : null;
}

export type LinkInput = Readonly<{ bankName: string; accountLast4: string; cardLast4: string | null }>;

export function parseLinkInput(raw: Readonly<Record<string, unknown>>): { ok: true; value: LinkInput } | { ok: false; error: WalletError } {
  const bankName = parseText(raw.bankName, 2, BANK_NAME_MAX);
  if (!bankName) return { ok: false, error: "invalidBank" };
  const accountLast4 = parseLast4(raw.accountLast4);
  if (!accountLast4) return { ok: false, error: "invalidLast4" };
  const cardText = typeof raw.cardLast4 === "string" ? raw.cardLast4.trim() : "";
  const cardLast4 = cardText === "" ? null : parseLast4(cardText);
  if (cardText !== "" && !cardLast4) return { ok: false, error: "invalidLast4" };
  return { ok: true, value: { bankName, accountLast4, cardLast4 } };
}

/** The endings a bank text may name for this link. */
export function linkedEndings(link: Pick<BankLink, "accountLast4" | "cardLast4">): string[] {
  return link.cardLast4 ? [link.accountLast4, link.cardLast4] : [link.accountLast4];
}

/** An amount in SAR as a fixed two-decimal string (Arabic-Indic digits accepted); null when invalid. */
export function parseAmount(value: unknown): string | null {
  const raw = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : "";
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(asciiDigits(raw).replace(/٫/g, "."));
  if (!match) return null;
  const whole = match[1].replace(/^0+(?=\d)/, "");
  const cents = (match[2] ?? "").padEnd(2, "0");
  const minor = BigInt(whole) * BigInt(100) + BigInt(cents);
  if (minor <= BigInt(0) || minor > BigInt(100_000_000) * BigInt(100)) return null;
  return `${whole}.${cents}`;
}

/** A quantity: positive, at most two decimals, at most 1,000,000. */
export function parseQuantity(value: unknown): string | null {
  const raw = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : "";
  const match = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(asciiDigits(raw).replace(/٫/g, "."));
  if (!match) return null;
  const quantity = Number(`${match[1]}.${match[2] ?? "0"}`);
  return quantity > 0 && quantity <= 1_000_000 ? quantity.toFixed(2) : null;
}

/** Today's calendar date in Riyadh (UTC+3, no DST), as YYYY-MM-DD. */
export function riyadhToday(now: number = Date.now()): string {
  return new Date(now + 3 * 3_600_000).toISOString().slice(0, 10);
}

/** A YYYY-MM-DD date not after today (Riyadh) and not before 2020, as noon Riyadh time (ISO). */
export function parseSpendDate(value: unknown, now: number = Date.now()): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const at = Date.parse(`${value}T12:00:00+03:00`);
  if (!Number.isFinite(at) || value > riyadhToday(now) || value < "2020-01-01") return null;
  // Today: the time of recording, so a cash spend never sorts ahead of later bank texts.
  return value === riyadhToday(now) ? new Date(now).toISOString() : new Date(at).toISOString();
}

/** Spare parts bought with a spending entry, added to the branch inventory (optional). */
export type PartsInput = Readonly<{ itemId: string | null; newName: string | null; unit: string; quantity: string }>;

export type ClassifyInput = Readonly<{
  category: WalletCategory;
  cardId: string | null;
  description: string;
  parts: PartsInput | null;
}>;

/** What a spending entry was for. The invoice photo is checked by the caller. */
export function parseClassifyInput(raw: Readonly<Record<string, unknown>>): { ok: true; value: ClassifyInput } | { ok: false; error: WalletError } {
  if (!isWalletCategory(raw.category)) return { ok: false, error: "invalidCategory" };
  const description = parseText(raw.description, 2, DESCRIPTION_MAX);
  if (!description) return { ok: false, error: "invalidDescription" };
  let cardId: string | null = null;
  if (raw.category === "maintenance_card") {
    if (!isUuid(raw.cardId)) return { ok: false, error: "invalidCard" };
    cardId = raw.cardId;
  }
  let parts: PartsInput | null = null;
  if (raw.category === "spare_parts" && raw.addToInventory === "1") {
    const quantity = parseQuantity(raw.partQuantity);
    if (!quantity) return { ok: false, error: "invalidQuantity" };
    const unit = isInventoryUnit(raw.partUnit) ? raw.partUnit : "piece";
    if (isUuid(raw.partItemId)) parts = { itemId: raw.partItemId, newName: null, unit, quantity };
    else {
      const newName = parseText(raw.partName, 2, 120);
      if (!newName) return { ok: false, error: "invalidItem" };
      parts = { itemId: null, newName, unit, quantity };
    }
  }
  return { ok: true, value: { category: raw.category, cardId, description, parts } };
}

export type ManualInput = ClassifyInput & Readonly<{ requestId: string; amount: string; occurredAt: string }>;

/** Cash spending recorded by hand: amount and date as well as the purpose. */
export function parseManualInput(raw: Readonly<Record<string, unknown>>, now: number = Date.now()): { ok: true; value: ManualInput } | { ok: false; error: WalletError } {
  if (!isUuid(raw.requestId)) return { ok: false, error: "failed" };
  const amount = parseAmount(raw.amount);
  if (!amount) return { ok: false, error: "invalidAmount" };
  const occurredAt = parseSpendDate(raw.occurredOn, now);
  if (!occurredAt) return { ok: false, error: "invalidDate" };
  const classified = parseClassifyInput(raw);
  if (!classified.ok) return classified;
  return { ok: true, value: { ...classified.value, requestId: raw.requestId, amount, occurredAt } };
}
