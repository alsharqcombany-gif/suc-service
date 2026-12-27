import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cookies, headers } from "next/headers";
import { getAuditLogger, getAuditRequestContext } from "@/features/audit/server";
import type { AuditEventInput } from "@/features/audit/types";
import { clientIp } from "@/features/registration/server";
import { MAX_PASSWORD_BYTES, normalizePhone, parseLoginIdentifier } from "@/features/registration/model";
import { lookupLoginEmail } from "@/features/registration/supabase";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatPhone } from "@/lib/phone";
import { ROLE_BY_KEY, type SystemRoleKey } from "@/lib/roles";
import { accountDisplayName, accountLabel } from "./display-name";
import { mapAuthError, validateNewPassword, type AuthErrorCode } from "./errors";
import { newRecoveryCode, newRecoveryTicket, parseRecoveryCode, RECOVERY_ACCOUNT_COOKIE, RECOVERY_ACCOUNT_SECONDS, RECOVERY_COOKIE, RECOVERY_REQUESTS_COOKIE, RECOVERY_REQUESTS_WAIT_SECONDS, recoveryCodeHash, recoveryCookieOptions, recoveryRequests, recoveryRequestsCookie, recoveryTicketHash, type RecoveryCreateResult, type RecoveryRefuseResult } from "./recovery";
import { effectiveRoleOf, getSignedInUser, isViewTabRequest } from "./session";
import { attemptAllowed, throttleBucket } from "./throttle";

/** Database calls of password recovery (migrations 20261224210000, 20261226120000, 20261227150000 and 20261227170000). No code or password is ever logged. */

const production = () => process.env.NODE_ENV === "production";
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

/** What the person typed on this device to ask for a code; null: nothing, or its time is over. */
export async function recoveryAccount(): Promise<string | null> {
  return (await cookies()).get(RECOVERY_ACCOUNT_COOKIE)?.value || null;
}

/** Seconds until this device may ask for a code again; 0: now. */
export async function recoveryRequestWait(): Promise<number> {
  return recoveryRequests((await cookies()).get(RECOVERY_REQUESTS_COOKIE)?.value, Date.now()).wait;
}

/** Back to the first step: another account, or a new code. */
export async function forgetRecoveryAccount(): Promise<void> {
  (await cookies()).delete(RECOVERY_ACCOUNT_COOKIE);
}

/**
 * "Forgot password": tells the Admins that this person asks for a code, if the account exists. "ok" says only that this
 * device goes on to the code step: whether the account exists is never told. Three requests
 * from a device, then ten minutes; also limited per typed identifier and per address, for whoever deletes the cookie.
 */
export async function requestRecovery(typedIdentifier: string): Promise<"ok" | AuthErrorCode> {
  const identifier = parseLoginIdentifier(typedIdentifier);
  if (!identifier) return "missingFields";
  const asked = (user: string | null, failureReason?: "rate_limited" | "unknown_account") =>
    audit({ action: "auth.password.reset_requested", actor: { type: "anonymous", attemptedIdentifier: identifier.identifier }, ...(user ? { entity: { type: "user", id: user } } : {}), ...(failureReason ? { outcome: "failure", failureReason } : { outcome: "success" }) });
  try {
    const store = await cookies();
    const requests = recoveryRequests(store.get(RECOVERY_REQUESTS_COOKIE)?.value, Date.now());
    if (requests.wait > 0) {
      await asked(null, "rate_limited");
      return "recoveryLimit";
    }
    const admin = createSupabaseAdminClient();
    const ip = await clientIp();
    if (!(await attemptAllowed(admin, "recovery-request", identifier.phone ?? identifier.identifier)) || (ip && !(await attemptAllowed(admin, "recovery-request", `ip:${ip}`)))) {
      await asked(null, "rate_limited");
      return "rateLimited";
    }
    // An unknown account goes through the same steps.
    const email = (await lookupLoginEmail(admin, identifier.identifier, identifier.phone)) ?? "unknown@invalid";
    const { data, error } = await admin.rpc("password_recovery_request", { p_email: email });
    if (error) {
      report("request", error.code);
      return "unavailable";
    }
    const { result, user } = data as { result: "sent" | "none"; user: string | null };
    await asked(user, result === "none" ? "unknown_account" : undefined);
    // An older recovery of this browser, perhaps of another account, must not take over.
    store.delete(RECOVERY_COOKIE);
    store.set(RECOVERY_ACCOUNT_COOKIE, typedIdentifier.trim(), recoveryCookieOptions(production(), RECOVERY_ACCOUNT_SECONDS));
    // Counted whether or not the account exists.
    store.set(RECOVERY_REQUESTS_COOKIE, recoveryRequestsCookie(requests.count + 1, Date.now()), recoveryCookieOptions(production(), RECOVERY_REQUESTS_WAIT_SECONDS));
    return "ok";
  } catch (error) {
    report("request", error instanceof Error ? error.name : undefined);
    return "unavailable";
  }
}

/**
 * Checks the code for the account this device asked with. "ok": this device may set a new password now. An unknown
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
    const checked = await admin.rpc("password_recovery_redeem", { p_email: email, p_code_hash: recoveryCodeHash(secret(), email, code), p_ticket_hash: recoveryTicketHash(ticket) });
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
    const store = await cookies();
    store.set(RECOVERY_COOKIE, ticket, recoveryCookieOptions(production()));
    store.delete(RECOVERY_ACCOUNT_COOKIE);
    store.delete(RECOVERY_REQUESTS_COOKIE);
    return "ok";
  } catch (error) {
    report("verify", error instanceof Error ? error.name : undefined);
    return "unavailable";
  }
}

const ticketOfDevice = async () => recoveryTicketHash((await cookies()).get(RECOVERY_COOKIE)?.value);

/** Whether this device may set a new password now: false without a ticket, or when it is over or already used. */
export async function deviceRecovery(): Promise<boolean> {
  const hash = await ticketOfDevice();
  if (!hash) return false;
  const { data, error } = await createSupabaseAdminClient().rpc("password_recovery_state", { p_ticket_hash: hash });
  if (error) report("state", error.code);
  return (data as { state: string }[] | null)?.[0]?.state === "open";
}

/** Someone who asks for a code. `phone` is the registered one, held by the server: the owner of an account cannot change it alone. */
export type RecoveryRequest = Readonly<{ id: string; userId: string; name: string; username: string | null; phone: string | null; role: SystemRoleKey | null; askedAt: string; /** A code is already made and works until then. */ codeUntil: string | null }>;

/** Requests the signed-in manager can answer now; null when they cannot be read. */
export async function listRecoveryRequests(): Promise<readonly RecoveryRequest[] | null> {
  const manager = await recoveryManager();
  if (!manager) return [];
  const admin = createSupabaseAdminClient();
  const { data, error } = await admin.rpc("password_recovery_open_requests", { p_actor: manager.id });
  if (error) { report("requests", error.code); return null; }
  const people = await Promise.all((data as { id: string; user_id: string; asked_at: string; code_until: string | null }[]).map(async (row): Promise<RecoveryRequest | null> => {
    const user = (await admin.auth.admin.getUserById(row.user_id)).data.user;
    if (!user) return null;
    const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);
    const phone = text(user.app_metadata.contact_phone) ?? (user.phone ? `+${user.phone.replace(/^\+/, "")}` : null);
    return {
      id: row.id, userId: row.user_id, name: accountLabel(user), username: text(user.app_metadata.username), role: effectiveRoleOf(user), askedAt: row.asked_at, codeUntil: row.code_until,
      phone: phone ? formatPhone(phone) : null,
    };
  }));
  return people.filter((person) => person !== null);
}

/** A manager refuses a request (it was not them): it ends, with any code made for it. */
export async function refuseRecovery(id: string): Promise<RecoveryRefuseResult> {
  const manager = await recoveryManager();
  if (!manager) return "forbidden";
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) return "none";
  try {
    const { data, error } = await createSupabaseAdminClient().rpc("password_recovery_refuse", { p_id: id, p_actor: manager.id });
    if (error) {
      if (error.message.includes("suc:recovery_forbidden")) return "forbidden";
      report("refuse", error.code);
      return "failed";
    }
    if (typeof data !== "string") return "none";
    await audit({ action: "auth.password.recovery_refused", actor: manager.actor, entity: { type: "user", id: data }, outcome: "success" });
    return "refused";
  } catch (error) {
    report("refuse", error instanceof Error ? error.name : undefined);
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
    if (!ticket || !(await deviceRecovery())) {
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
