import { createHash, createHmac, randomBytes, randomInt } from "node:crypto";
import type { SystemRoleKey } from "../../lib/roles";

/**
 * Password recovery with a one-time code: the only way to a new password (user decision 2026-12-26). An Admin or
 * the Developer manages it, each alone (migrations 20261224210000_password_recovery and
 * 20261226120000_password_recovery_managers). The code opens nothing by itself: the device that typed it shows a
 * number, and the manager, who calls the person on their registered phone, types the number they read out. The
 * rules (minutes, one use, wrong tries, codes per hour, who may manage) live in the database; here are the code,
 * the device's ticket and its number, and their keyed hashes.
 */
export const RECOVERY_COOKIE = "suc-recovery";
export const RECOVERY_CODE_DIGITS = 8;
export const RECOVERY_NUMBER_DIGITS = 4;
/** As long as the database can accept the ticket: 30 minutes for the manager, then 10 to choose the password. */
export const RECOVERY_TICKET_SECONDS = 40 * 60;

/** Why a code cannot be made. */
export type RecoveryCreateError = "forbidden" | "account" | "limit" | "failed";
export type RecoveryCreateResult = Readonly<{ ok: true; code: string; /** How long it works. */ seconds: number }> | Readonly<{ ok: false; error: RecoveryCreateError }>;

/** What this device can do: wait for a manager's call (showing the number to read out), or set a password. */
export type RecoveryState = Readonly<{ state: "waiting"; number: string; seconds: number }> | Readonly<{ state: "open" }>;
/** A manager's answer to a request: the device is confirmed, or why not. */
export type RecoveryConfirmResult = "ok" | "wrong" | "locked" | "denied" | "none" | "forbidden" | "failed";

/** An account a manager can make a code for, found by name, username, email or phone. */
export type RecoveryAccount = Readonly<{ id: string; name: string; identifier: string; role: SystemRoleKey }>;
/** `more`: others match too. null: could not be read. */
export type RecoverySearch = Readonly<{ accounts: readonly RecoveryAccount[]; more: boolean }> | null;

export function newRecoveryCode(): string {
  return String(randomInt(0, 10 ** RECOVERY_CODE_DIGITS)).padStart(RECOVERY_CODE_DIGITS, "0");
}

/** The digits as typed: spaces and dashes are ignored, Arabic, Persian and Hindi digits are accepted; null when it is not a code. */
export function parseRecoveryCode(value: string, length = RECOVERY_CODE_DIGITS): string | null {
  if (value.length > 40) return null;
  const digits = value
    .replace(/[\u0660-\u0669]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/[\u0966-\u096f]/g, (digit) => String(digit.charCodeAt(0) - 0x0966))
    .replace(/[\s\u200e\u200f\u202a-\u202e\u2066-\u2069-]/g, "");
  return digits.length === length && /^[0-9]+$/.test(digits) ? digits : null;
}

/** What the database stores: bound to the account and useless without the server's secret, even though a code is short. */
export function recoveryCodeHash(secret: string, email: string, code: string): string {
  if (!secret) throw new Error("recovery codes need the server secret");
  return createHmac("sha256", secret).update(`suc-password-recovery\n${email.trim().toLowerCase()}\n${code}`, "utf8").digest("hex");
}

/** The number the device shows: derived from its ticket with the server's secret, so nobody else can work it out. */
export function recoveryNumber(secret: string, ticket: string): string {
  if (!secret) throw new Error("recovery codes need the server secret");
  const value = createHmac("sha256", secret).update(`suc-password-recovery-number\n${ticket}`, "utf8").digest().readUInt32BE(0);
  return String(value % 10 ** RECOVERY_NUMBER_DIGITS).padStart(RECOVERY_NUMBER_DIGITS, "0");
}

/** What the database stores of that number, bound to the account. */
export function recoveryNumberHash(secret: string, email: string, number: string): string {
  if (!secret) throw new Error("recovery codes need the server secret");
  return createHmac("sha256", secret).update(`suc-password-recovery-confirm\n${email.trim().toLowerCase()}\n${number}`, "utf8").digest("hex");
}

export function newRecoveryTicket(): string {
  return randomBytes(32).toString("base64url");
}

/** Null for anything that is not a well-formed ticket (never hashed, never queried). */
export function recoveryTicketHash(ticket: string | null | undefined): string | null {
  if (typeof ticket !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(ticket)) return null;
  return createHash("sha256").update(ticket, "utf8").digest("hex");
}

export function recoveryCookieOptions(secure: boolean) {
  return { httpOnly: true, sameSite: "strict" as const, secure, path: "/", maxAge: RECOVERY_TICKET_SECONDS };
}
