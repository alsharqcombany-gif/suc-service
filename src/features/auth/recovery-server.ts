import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cookies, headers } from "next/headers";
import { getAuditLogger, getAuditRequestContext } from "@/features/audit/server";
import type { AuditEventInput } from "@/features/audit/types";
import { isInternalEmail, MAX_PASSWORD_BYTES, normalizePhone, parseLoginIdentifier } from "@/features/registration/model";
import { lookupLoginEmail } from "@/features/registration/supabase";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatPhone } from "@/lib/phone";
import { ROLE_BY_KEY, type SystemRoleKey } from "@/lib/roles";
import { loadAccounts } from "./account-directory";
import { accountDisplayName, accountLabel } from "./display-name";
import { mapAuthError, validateNewPassword, type AuthErrorCode } from "./errors";
import { newRecoveryCode, newRecoveryTicket, parseRecoveryCode, RECOVERY_COOKIE, RECOVERY_NUMBER_DIGITS, recoveryCodeHash, recoveryCookieOptions, recoveryNumber, recoveryNumberHash, recoveryTicketHash, type RecoveryConfirmResult, type RecoveryCreateResult, type RecoverySearch, type RecoveryState } from "./recovery";
import { effectiveRoleOf, getSignedInUser, isViewTabRequest } from "./session";
import { attemptAllowed, throttleBucket } from "./throttle";

/** Database calls of password recovery (migrations 20261224210000 and 20261226120000). No code or password is ever logged. */

const secret = () => process.env.SUPABASE_SECRET_KEY ?? "";

function report(step: string, code: string | undefined) {
  console.error(JSON.stringify({ level: "error", source: "password-recovery", step, code: code ?? "unknown" }));
}

async function audit(event: Omit<AuditEventInput, "request">): Promise<boolean> {
  try {
    const result = await getAuditLogger().record({ ...event, request: getAuditRequestContext(await headers()) });
    if (result.status !== "failed") return true;
  } catch { /* reported below */ }
  report("audit", event.action);
  return false;
}

/** Who manages recoveries: the real, signed-in Admin or Developer; never while viewing as someone. */
async function recoveryManager() {
  const user = await getSignedInUser().catch(() => null);
  if (!user || (user.role !== "admin" && user.role !== "developer") || (await isViewTabRequest())) return null;
  return { id: user.id, actor: { type: "user", userId: user.id, role: ROLE_BY_KEY[user.role] } as const };
}

/** At most this many accounts are shown for a search. */
const SEARCH_LIMIT = 8;

/** Accounts a manager can make a code for: active, with a role, not their own and not the Developer's (checked again by the database). */
export async function searchRecoveryAccounts(typed: string): Promise<RecoverySearch> {
  const manager = await recoveryManager();
  const query = typed.trim().toLowerCase().slice(0, 100);
  if (!manager || !query) return { accounts: [], more: false };
  const admin = createSupabaseAdminClient();
  // The directory holds no phone numbers: a whole number is looked up as at sign-in.
  const phone = normalizePhone(query);
  const [rows, phoneEmail] = await Promise.all([loadAccounts(admin), phone ? lookupLoginEmail(admin, phone, phone) : null]);
  const found = rows.flatMap((row) => {
    const role = effectiveRoleOf(row);
    if (!role || role === "developer" || row.id === manager.id || (row.banned_until && Date.parse(row.banned_until) > Date.now())) return [];
    const text = (value: unknown) => (typeof value === "string" ? value : "");
    const email = isInternalEmail(row.email) ? "" : row.email ?? "";
    const username = text(row.app_metadata.username);
    const name = accountLabel(row, email || "—");
    const matches = [name, username, email].some((value) => value.toLowerCase().includes(query)) || (phoneEmail && row.email === phoneEmail);
    return matches ? [{ id: row.id, name, identifier: username || email || "—", role }] : [];
  }).sort((a, b) => a.name.localeCompare(b.name, "ar"));
  return { accounts: found.slice(0, SEARCH_LIMIT), more: found.length > SEARCH_LIMIT };
}

/** Makes a code for an account; refused unless it is recorded. */
export async function createRecoveryCode(userId: string): Promise<RecoveryCreateResult> {
  const manager = await recoveryManager();
  if (!manager) return { ok: false, error: "forbidden" };
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(userId) || userId === manager.id) return { ok: false, error: "account" };
  const { actor } = manager;
  const entity = { type: "user", id: userId } as const;
  try {
    const admin = createSupabaseAdminClient();
    const { data } = await admin.auth.admin.getUserById(userId);
    const email = data.user?.email;
    if (!email) return { ok: false, error: "account" };
    const code = newRecoveryCode();
    const created = await admin.rpc("password_recovery_create", { p_user: userId, p_actor: manager.id, p_code_hash: recoveryCodeHash(secret(), email, code) });
    if (created.error || typeof created.data !== "string") {
      const refusal = /suc:recovery_(forbidden|account|limit)/.exec(created.error?.message ?? "")?.[1] as "forbidden" | "account" | "limit" | undefined;
      if (!refusal) report("create", created.error?.code);
      await audit({ action: "auth.password.recovery_code_created", actor, entity, outcome: "failure", failureReason: refusal === "limit" ? "rate_limited" : refusal ? "forbidden" : "internal_error" });
      return { ok: false, error: refusal ?? "failed" };
    }
    if (!(await audit({ action: "auth.password.recovery_code_created", actor, entity, outcome: "success" }))) {
      // Not recorded: the code must not exist.
      await admin.rpc("password_recovery_revoke", { p_user: userId });
      return { ok: false, error: "failed" };
    }
    return { ok: true, code, seconds: Math.max(0, Math.round((Date.parse(created.data) - Date.now()) / 1000)) };
  } catch (error) {
    report("create", error instanceof Error ? error.name : undefined);
    return { ok: false, error: "failed" };
  }
}

/**
 * Checks a code typed on the sign-in side. "ok": this device now shows its number and waits for the manager's call. An unknown
 * account and a wrong, used or expired code get the same answer; tries are limited per typed identifier and per account.
 */
export async function acceptRecoveryCode(typedIdentifier: string, typedCode: string): Promise<"ok" | AuthErrorCode> {
  if (!typedIdentifier.trim() || !typedCode.trim()) return "missingFields";
  const identifier = parseLoginIdentifier(typedIdentifier);
  if (!identifier) return "recoveryCodeInvalid";
  const anonymous = { type: "anonymous", attemptedIdentifier: identifier.identifier } as const;
  const refused = (failureReason: "rate_limited" | "invalid_credentials" | "account_locked", user?: string | null) =>
    audit({ action: "auth.password.recovery_code_failed", actor: anonymous, outcome: "failure", failureReason, ...(user ? { entity: { type: "user", id: user } } : {}) });
  try {
    const admin = createSupabaseAdminClient();
    if (!(await attemptAllowed(admin, "recovery", identifier.phone ?? identifier.identifier))) {
      await refused("rate_limited");
      return "rateLimited";
    }
    const code = parseRecoveryCode(typedCode);
    if (!code) return "recoveryCodeInvalid";
    // An unknown account goes through the same steps.
    const email = (await lookupLoginEmail(admin, identifier.identifier, identifier.phone)) ?? "unknown@invalid";
    const ticket = newRecoveryTicket();
    const checked = await admin.rpc("password_recovery_verify", { p_email: email, p_code_hash: recoveryCodeHash(secret(), email, code), p_ticket_hash: recoveryTicketHash(ticket), p_confirm_hash: recoveryNumberHash(secret(), email, recoveryNumber(secret(), ticket)) });
    if (checked.error) {
      report("verify", checked.error.code);
      return "unavailable";
    }
    const { result, user } = checked.data as { result: string; user: string | null };
    if (result !== "ok" || !user) {
      await refused(result === "locked" ? "account_locked" : "invalid_credentials", user);
      return "recoveryCodeInvalid";
    }
    if (!(await audit({ action: "auth.password.recovery_code_accepted", actor: { type: "system", component: "password-recovery" }, entity: { type: "user", id: user }, outcome: "success" }))) {
      await admin.rpc("password_recovery_revoke", { p_user: user });
      return "unavailable";
    }
    (await cookies()).set(RECOVERY_COOKIE, ticket, recoveryCookieOptions(process.env.NODE_ENV === "production"));
    return "ok";
  } catch (error) {
    report("verify", error instanceof Error ? error.name : undefined);
    return "unavailable";
  }
}

const ticketOfDevice = async () => recoveryTicketHash((await cookies()).get(RECOVERY_COOKIE)?.value);

/** What this device's ticket can do now; null: no ticket, or it is over, refused or already used. */
export async function deviceRecovery(): Promise<RecoveryState | null> {
  const ticket = (await cookies()).get(RECOVERY_COOKIE)?.value;
  const hash = recoveryTicketHash(ticket);
  if (!ticket || !hash) return null;
  const { data, error } = await createSupabaseAdminClient().rpc("password_recovery_state", { p_ticket_hash: hash });
  if (error) report("state", error.code);
  const row = (data as { state: string; expires_at: string }[] | null)?.[0];
  if (!row) return null;
  if (row.state === "open") return { state: "open" };
  return { state: "waiting", number: recoveryNumber(secret(), ticket), seconds: Math.max(0, Math.round((Date.parse(row.expires_at) - Date.now()) / 1000)) };
}

/** A person whose device waits for a manager's call. `phone` is the registered one, held by the server: the owner of an account cannot change it alone. */
export type RecoveryRequest = Readonly<{ id: string; name: string; username: string | null; phone: string | null; role: SystemRoleKey | null; askedAt: string }>;

/** Requests the signed-in manager can confirm now; null when they cannot be read. Never the number: it must come from the person. */
export async function listRecoveryRequests(): Promise<readonly RecoveryRequest[] | null> {
  const manager = await recoveryManager();
  if (!manager) return [];
  const admin = createSupabaseAdminClient();
  const { data, error } = await admin.rpc("password_recovery_waiting", { p_actor: manager.id });
  if (error) { report("waiting", error.code); return null; }
  const people = await Promise.all((data as { id: string; user_id: string; asked_at: string }[]).map(async (row): Promise<RecoveryRequest | null> => {
    const user = (await admin.auth.admin.getUserById(row.user_id)).data.user;
    if (!user) return null;
    const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);
    const phone = text(user.app_metadata.contact_phone) ?? (user.phone ? `+${user.phone.replace(/^\+/, "")}` : null);
    return {
      id: row.id, name: accountLabel(user), username: text(user.app_metadata.username), role: effectiveRoleOf(user), askedAt: row.asked_at,
      phone: phone ? formatPhone(phone) : null,
    };
  }));
  return people.filter((person) => person !== null);
}

/** A manager's answer to a request: the number the person read out, or null to refuse it (not them). */
export async function confirmRecovery(id: string, typedNumber: string | null): Promise<RecoveryConfirmResult> {
  const manager = await recoveryManager();
  if (!manager) return "forbidden";
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) return "none";
  const number = typedNumber === null ? null : parseRecoveryCode(typedNumber, RECOVERY_NUMBER_DIGITS);
  if (typedNumber !== null && !number) return "wrong"; // not four digits: nothing was tried
  try {
    const admin = createSupabaseAdminClient();
    const waiting = await admin.rpc("password_recovery_waiting", { p_actor: manager.id });
    if (waiting.error) { report("waiting", waiting.error.code); return "failed"; }
    const request = (waiting.data as { id: string; user_id: string }[]).find((row) => row.id === id);
    const email = request ? (await admin.auth.admin.getUserById(request.user_id)).data.user?.email : null;
    if (!request || !email) return "none";
    const answered = await admin.rpc("password_recovery_confirm", { p_id: id, p_actor: manager.id, p_confirm_hash: number === null ? null : recoveryNumberHash(secret(), email, number) });
    if (answered.error) {
      if (answered.error.message.includes("suc:recovery_forbidden")) return "forbidden";
      report("confirm", answered.error.code);
      return "failed";
    }
    const { result } = answered.data as { result: "ok" | "wrong" | "locked" | "denied" | "none" };
    if (result === "none") return "none";
    const recorded = await audit({
      action: "auth.password.recovery_confirmed", actor: manager.actor, entity: { type: "user", id: request.user_id },
      ...(result === "ok" ? { outcome: "success" } : { outcome: "failure", failureReason: result === "denied" ? "forbidden" : result === "locked" ? "account_locked" : "invalid_credentials" }),
    });
    if (!recorded && result === "ok") {
      // Not recorded: it must not count.
      await admin.rpc("password_recovery_revoke", { p_user: request.user_id });
      return "failed";
    }
    return result;
  } catch (error) {
    report("confirm", error instanceof Error ? error.name : undefined);
    return "failed";
  }
}

/** Every sign-in counter of an account: its email, and each identifier it may have typed. */
function loginBuckets(user: { email?: string | null; phone?: string | null; app_metadata?: Record<string, unknown> }): string[] {
  const text = (value: unknown) => (typeof value === "string" && value ? value : null);
  const phones = [user.phone ? `+${user.phone.replace(/^\+/, "")}` : null, text(user.app_metadata?.contact_phone)].map((phone) => (phone ? normalizePhone(phone) : null));
  const keys = [user.email ? `account:${user.email}` : null, user.email, text(user.app_metadata?.username), ...phones].filter((key): key is string => Boolean(key));
  return [...keys.map((key) => throttleBucket("login", key)), ...keys.map((key) => throttleBucket("recovery", key))];
}

/**
 * Sets the new password with this device's ticket: once, for the ticket's own account. null: no ticket on this device
 * (the caller continues with the session of an invitation link).
 */
export async function setRecoveredPassword(password: string, confirmation: string): Promise<"done" | AuthErrorCode | null> {
  const store = await cookies();
  if (!store.has(RECOVERY_COOKIE)) return null;
  const ticket = await ticketOfDevice();
  const invalid = validateNewPassword(password, confirmation) ?? (Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES ? "passwordTooLong" as const : null);
  try {
    const admin = createSupabaseAdminClient();
    const recovery = ticket ? await deviceRecovery() : null;
    if (recovery?.state === "waiting") return "recoveryWaiting";
    if (!ticket || !recovery) {
      store.delete(RECOVERY_COOKIE);
      return "recoveryExpired";
    }
    if (invalid) return invalid;
    const used = await admin.rpc("password_recovery_use", { p_ticket_hash: ticket });
    if (used.error) { report("use", used.error.code); return "unavailable"; }
    if (typeof used.data !== "string") {
      store.delete(RECOVERY_COOKIE);
      return "recoveryExpired";
    }
    const updated = await admin.auth.admin.updateUserById(used.data, { password });
    if (updated.error || !updated.data.user) {
      // Refused by Supabase (a weak password): the same ticket may try another.
      const reopened = await admin.rpc("password_recovery_reopen", { p_ticket_hash: ticket });
      if (reopened.data !== true) store.delete(RECOVERY_COOKIE);
      const error = mapAuthError(updated.error);
      if (error !== "weakPassword") report("update", updated.error?.code);
      return error;
    }
    store.delete(RECOVERY_COOKIE);
    const signedOutEverywhere = await finish(admin, ticket, updated.data.user);
    await audit({
      action: "auth.password.reset_completed", actor: { type: "system", component: "password-recovery" }, entity: { type: "user", id: used.data }, outcome: "success",
      metadata: { method: "support_code", signedOutEverywhere },
    });
    // Also an old session of this browser.
    await (await createSupabaseServerClient()).auth.signOut({ scope: "local" }).catch(() => undefined);
    return "done";
  } catch (error) {
    report("set", error instanceof Error ? error.name : undefined);
    return "unavailable";
  }
}

/** Ends the account's sessions and tells the person and the Admins; tried twice, because the password is already set. */
async function finish(admin: SupabaseClient, ticket: string, user: Parameters<typeof accountDisplayName>[0] & Parameters<typeof loginBuckets>[0]): Promise<boolean> {
  const username = typeof user.app_metadata?.username === "string" ? user.app_metadata.username : null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { error } = await admin.rpc("password_recovery_finish", { p_ticket_hash: ticket, p_name: accountDisplayName(user) ?? username, p_login_buckets: loginBuckets(user) });
    if (!error) return true;
    report("finish", error.code);
  }
  return false;
}
