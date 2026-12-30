/**
 * Account suspension and deletion (user decisions 2026-12-22, migration 20261223120000_account_lifecycle).
 * The database enforces every rule; this module only names its states and errors for the app.
 */

/** null: active. */
export type AccountState = Readonly<{ state: "suspended" | "pending_deletion" | "deleted"; purgeAfter: string | null; reason: string | null }>;

export const ACCOUNT_REASON_MIN = 2;
export const ACCOUNT_REASON_MAX = 1000;

export const ACCOUNT_ERRORS = [
  "forbidden", "notFound", "self", "protected", "lastAdmin", "alreadyBlocked", "reason",
  "balance", "responsibilities", "notBlocked", "deleted", "invalidRole", "invalidBranch", "failed",
] as const;
export type AccountError = (typeof ACCOUNT_ERRORS)[number];

/** `suc:account_<error>` raised by the database functions; anything else is a failure. */
export function accountErrorOf(message: string | undefined): AccountError {
  const match = /suc:account_([A-Za-z]+)/.exec(message ?? "");
  const code = match?.[1] as AccountError | undefined;
  return code && (ACCOUNT_ERRORS as readonly string[]).includes(code) ? code : "failed";
}

export function parseAccountReason(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const reason = value.trim();
  return reason.length >= ACCOUNT_REASON_MIN && reason.length <= ACCOUNT_REASON_MAX ? reason : null;
}
