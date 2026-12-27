import { createHash, createHmac, randomBytes, randomInt } from "node:crypto";

/**
 * Password recovery with a one-time code: the only way to a new password (user decisions 2026-12-26 and 2026-12-27).
 * The person asks for a code with their name, email or phone; an Admin or the Developer makes it and sends it to them;
 * the right code opens the new password form on that device at once. Whoever holds the code gets in, so it must reach
 * only the account's owner. The rules (minutes, one use, wrong tries, codes and requests per hour, who may manage)
 * live in the database (migrations 20261224210000, 20261226120000 and 20261227150000); here are the code, the device's
 * ticket and their hashes.
 */
export const RECOVERY_COOKIE = "suc-recovery";
export const RECOVERY_CODE_DIGITS = 8;
/** As long as the database accepts the ticket: 10 minutes to choose the password. */
export const RECOVERY_TICKET_SECONDS = 10 * 60;
/** What the person typed to ask for a code, so this device shows the code step, also after switching to another app and back. */
export const RECOVERY_ACCOUNT_COOKIE = "suc-recovery-account";
export const RECOVERY_ACCOUNT_SECONDS = 2 * 60 * 60;

/** Why a code cannot be made. */
export type RecoveryCreateError = "forbidden" | "account" | "limit" | "failed";
export type RecoveryCreateResult = Readonly<{ ok: true; code: string; /** How long it works. */ seconds: number }> | Readonly<{ ok: false; error: RecoveryCreateError }>;

/** Requests for a code from one device (user decision 2026-12-27): three, then ten minutes from the last one. */
export const RECOVERY_REQUESTS_COOKIE = "suc-recovery-requests";
export const RECOVERY_REQUESTS = 3;
export const RECOVERY_REQUESTS_WAIT_SECONDS = 10 * 60;

/** The cookie holds "count.time of the last (s)"; over, missing or not ours: none. `wait`: seconds until this device may ask again. */
export function recoveryRequests(cookie: string | undefined, nowMs: number): Readonly<{ count: number; wait: number }> {
  const [, count, last] = /^([1-9])\.(\d{10})$/.exec(cookie ?? "") ?? [];
  const left = count ? Number(last) + RECOVERY_REQUESTS_WAIT_SECONDS - Math.floor(nowMs / 1000) : 0;
  if (left <= 0 || left > RECOVERY_REQUESTS_WAIT_SECONDS) return { count: 0, wait: 0 };
  return { count: Number(count), wait: Number(count) >= RECOVERY_REQUESTS ? left : 0 };
}

/** The cookie after one more request. */
export const recoveryRequestsCookie = (count: number, nowMs: number) => `${count}.${Math.floor(nowMs / 1000)}`;

/** A manager's refusal of a request, or why it did not happen. */
export type RecoveryRefuseResult = "refused" | "none" | "forbidden" | "failed";

export function newRecoveryCode(): string {
  return String(randomInt(0, 10 ** RECOVERY_CODE_DIGITS)).padStart(RECOVERY_CODE_DIGITS, "0");
}

/** The digits as typed: spaces and dashes are ignored, Arabic, Persian and Hindi digits are accepted; null when it is not a code. */
export function parseRecoveryCode(value: string): string | null {
  if (value.length > 40) return null;
  const digits = value
    .replace(/[\u0660-\u0669]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/[\u0966-\u096f]/g, (digit) => String(digit.charCodeAt(0) - 0x0966))
    .replace(/[\s\u200e\u200f\u202a-\u202e\u2066-\u2069-]/g, "");
  return digits.length === RECOVERY_CODE_DIGITS && /^[0-9]+$/.test(digits) ? digits : null;
}

/** What the database stores: bound to the account and useless without the server's secret, even though a code is short. */
export function recoveryCodeHash(secret: string, email: string, code: string): string {
  if (!secret) throw new Error("recovery codes need the server secret");
  return createHmac("sha256", secret).update(`suc-password-recovery\n${email.trim().toLowerCase()}\n${code}`, "utf8").digest("hex");
}

export function newRecoveryTicket(): string {
  return randomBytes(32).toString("base64url");
}

/** Null for anything that is not a well-formed ticket (never hashed, never queried). */
export function recoveryTicketHash(ticket: string | null | undefined): string | null {
  if (typeof ticket !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(ticket)) return null;
  return createHash("sha256").update(ticket, "utf8").digest("hex");
}

export function recoveryCookieOptions(secure: boolean, maxAge = RECOVERY_TICKET_SECONDS) {
  return { httpOnly: true, sameSite: "strict" as const, secure, path: "/", maxAge };
}
