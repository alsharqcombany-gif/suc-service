import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isLocale } from "@/i18n/config";
import { isRequestableRole } from "@/features/auth/accounts";
import type { AccountGateway, ClaimedRegistrationRequest, RegistrationRepository, StoredRegistrationRequest } from "./service";

/**
 * Supabase adapters. Both use the privileged (secret-key) client, so callers
 * must authorize first. Every state change is ONE conditional statement
 * (PostgREST → a single UPDATE/DELETE … WHERE … RETURNING), which Postgres
 * executes atomically: when two Admins race, the second statement re-checks
 * the WHERE clause after the first commits and matches no row.
 */

const TABLE = "registration_requests";
/** Listing columns: never the password hash. */
const COLUMNS = "id,status,full_name,username,email,phone,requested_role,locale,created_at";

type Row = {
  id: string;
  status: string;
  full_name: string;
  username: string;
  email: string | null;
  phone: string | null;
  requested_role: string;
  locale: string;
  created_at: string;
  password_hash?: string;
};

function toRequest(row: Row): StoredRegistrationRequest | null {
  if ((row.status !== "pending" && row.status !== "approving") || !isRequestableRole(row.requested_role)) return null;
  return {
    id: row.id,
    status: row.status,
    fullName: row.full_name,
    username: row.username,
    email: row.email,
    phone: row.phone,
    requestedRole: row.requested_role,
    locale: isLocale(row.locale) ? row.locale : "ar",
    createdAt: row.created_at,
  };
}

/**
 * PostgREST / Postgres codes meaning the registration schema is not installed:
 * table or function missing (PGRST205, PGRST202, 42P01, 42883).
 */
const MISSING_SCHEMA_CODES = new Set(["PGRST205", "PGRST202", "42P01", "42883"]);

export class StoreError extends Error {
  readonly code: string | undefined;
  constructor(operation: string, code: string | undefined) {
    // Codes only: PostgREST messages may echo submitted values.
    super(`registration_requests ${operation} failed (${code ?? "unknown"})`);
    this.name = "RegistrationStoreError";
    this.code = code;
  }
}

/** True when the migration `supabase/migrations/*_registration_requests.sql` has not been applied. */
export function isMissingSchemaError(error: unknown): boolean {
  return error instanceof StoreError && error.code !== undefined && MISSING_SCHEMA_CODES.has(error.code);
}

export function createSupabaseRegistrationRepository(client: SupabaseClient): RegistrationRepository {
  const table = () => client.from(TABLE);
  return {
    async insert(input) {
      // `username` is assigned by the column default (registration_employee_id_seq).
      const { data, error } = await table()
        .insert({
          full_name: input.fullName,
          email: input.email,
          phone: input.phone,
          password_hash: input.passwordHash,
          requested_role: input.requestedRole,
          locale: input.locale,
          created_at: input.now.toISOString(),
        })
        .select("username")
        .single();
      if (!error && data?.username) return { status: "created", username: data.username as string };
      if (error?.code === "23505") return { status: "duplicate" };
      throw new StoreError("insert", error?.code);
    },

    async listOpen() {
      const { data, error } = await table().select(COLUMNS).order("created_at", { ascending: true }).limit(500);
      if (error) throw new StoreError("list", error.code);
      return ((data ?? []) as Row[]).map(toRequest).filter((row): row is StoredRegistrationRequest => row !== null);
    },

    async claim(id, reviewerId, now, staleBefore) {
      const { data, error } = await table()
        .update({ status: "approving", claimed_by: reviewerId, claimed_at: now.toISOString() })
        .eq("id", id)
        // Pending, or an abandoned claim.
        .or(`status.eq.pending,and(status.eq.approving,claimed_at.lt."${staleBefore.toISOString()}")`)
        .select(`${COLUMNS},password_hash`);
      if (error) throw new StoreError("claim", error.code);
      const rows = (data ?? []) as Row[];
      if (rows.length !== 1 || !rows[0].password_hash) return null;
      const request = toRequest(rows[0]);
      return request ? ({ ...request, passwordHash: rows[0].password_hash } satisfies ClaimedRegistrationRequest) : null;
    },

    async release(id, reviewerId) {
      const { error } = await table()
        .update({ status: "pending", claimed_by: null, claimed_at: null })
        .eq("id", id)
        .eq("status", "approving")
        .eq("claimed_by", reviewerId);
      if (error) throw new StoreError("release", error.code);
    },

    async deleteClaimed(id, reviewerId) {
      const { error } = await table().delete().eq("id", id).eq("status", "approving").eq("claimed_by", reviewerId);
      if (error) throw new StoreError("deleteClaimed", error.code);
    },

    async deletePending(id) {
      const { data, error } = await table().delete().eq("id", id).eq("status", "pending").select("id");
      if (error) throw new StoreError("deletePending", error.code);
      return (data ?? []).length === 1;
    },

    async rateLimitHit(bucket, limit, windowSeconds) {
      const { data, error } = await client.rpc("registration_rate_limit_hit", { p_bucket: bucket, p_limit: limit, p_window_seconds: windowSeconds });
      if (error) throw new StoreError("rateLimit", error.code);
      return data === true;
    },
  };
}

export function createSupabaseAccountGateway(client: SupabaseClient): AccountGateway {
  async function check(fn: string, args: Record<string, string>) {
    const { data, error } = await client.rpc(fn, args);
    if (error) throw new StoreError(fn, error.code);
    return data === true;
  }
  return {
    usernameTaken: (username) => check("registration_username_taken", { p_username: username }),
    emailHasAccount: (email) => check("registration_email_has_account", { p_email: email }),
    phoneHasAccount: (phone) => check("registration_phone_has_account", { p_phone: phone }),

    async createAccount({ authEmail, passwordHash, fullName, locale, appMetadata }) {
      // Confirmed at creation: Admin approval is the only check, so no message is sent.
      const { data, error } = await client.auth.admin.createUser({
        email: authEmail,
        email_confirm: true,
        password_hash: passwordHash,
        user_metadata: { full_name: fullName, locale },
        app_metadata: appMetadata,
      });
      if (error) return { ok: false, reason: error.code === "email_exists" || error.code === "user_already_exists" ? "exists" : "failed" };
      return data.user ? { ok: true, userId: data.user.id } : { ok: false, reason: "failed" };
    },
  };
}

/** Sign-in lookup: the Auth email for a username, email, or contact phone, or null. */
export async function lookupLoginEmail(client: SupabaseClient, identifier: string, phone: string | null): Promise<string | null> {
  const { data, error } = await client.rpc("account_login_email", { p_identifier: identifier, p_phone: phone });
  if (error) throw new StoreError("account_login_email", error.code);
  return typeof data === "string" && data ? data : null;
}

/**
 * The password hash of an open request matching a username, email, or phone, or
 * null. Lets sign-in tell an applicant who typed the right password that the
 * request is still awaiting review.
 */
export async function lookupPendingRequestHash(client: SupabaseClient, identifier: string, phone: string | null): Promise<string | null> {
  const filters = [`username.eq.${JSON.stringify(identifier)}`, `email.eq.${JSON.stringify(identifier)}`];
  if (phone) filters.push(`phone.eq.${JSON.stringify(phone)}`);
  const { data, error } = await client.from(TABLE).select("password_hash").or(filters.join(",")).limit(1);
  if (error) throw new StoreError("pendingLookup", error.code);
  const rows = (data ?? []) as { password_hash: string }[];
  return rows[0]?.password_hash ?? null;
}
