import "server-only";
import packageJson from "../../../package.json";
import { auditStorageMode, getAuditReader, getAuditRequestContext, type AuditStorageMode } from "@/features/audit/server";
import type { AuditPage } from "@/features/audit/store";
import { headers } from "next/headers";
import { isInternalEmail } from "@/features/registration/model";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { formatPhone } from "@/lib/phone";
import { ROLE_BY_KEY, SYSTEM_ROLES, type SystemRoleKey } from "@/lib/roles";
import { ROLE_PERMISSIONS } from "@/features/auth/permissions";
import { resolveAccountStatus } from "@/features/auth/accounts";
import { resolveEffectiveRole } from "@/features/auth/permissions";
import type { AuditActor } from "@/features/audit/types";
import type { AuditQuery } from "@/features/audit/validation";
import { accountDisplayName, accountLabel } from "@/features/auth/display-name";
import { avatarUrlOf } from "@/features/avatars/model";
import { loadAccounts } from "@/features/auth/account-directory";
import { translationConnected } from "@/features/translation/google";
import { evaluateHealth, PLAN_LIMITS, type PlanLimits, type SystemHealth, type SystemMetrics } from "./health";

const USERS_PER_PAGE = 50;
/** Recent events on the overview: the card shows 5 and "Load more" adds 5 at a time. */
const RECENT_ACTIVITY_SIZE = 20;

export type DeveloperAccount = Readonly<{
  id: string;
  name: string | null;
  avatarUrl: string | null;
  identifier: string;
  role: SystemRoleKey | null;
  status: "active" | "invited" | "pending" | "none" | "banned";
  createdAt: string;
  lastSignInAt: string | null;
}>;

export type DeveloperSystemSummary = Readonly<{
  version: string;
  runtime: string;
  locales: readonly string[];
  roleCount: number;
  developerPermissionCount: number;
  authConnected: boolean;
  auditConnected: boolean;
  auditMode: AuditStorageMode;
  recentActivity: AuditPage | null;
  actorNames: Record<string, string>;
}>;

function developerActor(user: { id: string }): AuditActor {
  return { type: "user", userId: user.id, role: "Developer" };
}

export async function loadDeveloperSystemSummary(developer: { id: string }): Promise<DeveloperSystemSummary> {
  let authConnected = false;
  try {
    const result = await createSupabaseAdminClient().auth.admin.listUsers({ page: 1, perPage: 1 });
    authConnected = !result.error;
  } catch {
    authConnected = false;
  }

  let auditConnected = false;
  let recentActivity: AuditPage | null = null;
  let actorNames: Record<string, string> = {};
  try {
    const viewer = { actor: developerActor(developer), request: getAuditRequestContext(await headers()) };
    recentActivity = await getAuditReader().search(viewer, { from: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString(), page: 1, pageSize: RECENT_ACTIVITY_SIZE });
    auditConnected = true;
    actorNames = await loadDeveloperActorNames(recentActivity.items).catch(() => ({}));
  } catch {
    auditConnected = false;
  }

  return {
    version: packageJson.version,
    runtime: process.version,
    locales: ["ar", "en", "hi", "ur"],
    roleCount: SYSTEM_ROLES.length,
    developerPermissionCount: ROLE_PERMISSIONS.developer.length,
    authConnected,
    auditConnected,
    auditMode: auditStorageMode(),
    recentActivity,
    actorNames,
  };
}

type AuthUserLike = Readonly<{
  id: string;
  email?: string | null;
  phone?: string | null;
  app_metadata?: Record<string, unknown>;
  user_metadata?: Record<string, unknown>;
  banned_until?: string | null;
  created_at?: string;
  last_sign_in_at?: string | null;
}>;

/** One account as the accounts lists show it (Developer › Users, and the Admin's password recovery). */
export function toDeveloperAccount(user: AuthUserLike): DeveloperAccount {
  const effectiveRole = resolveEffectiveRole(user as Parameters<typeof resolveEffectiveRole>[0], process.env.DEVELOPER_EMAIL);
  const status = user.banned_until && Date.parse(user.banned_until) > Date.now()
    ? "banned"
    : resolveAccountStatus(user.app_metadata);
  const internalEmail = isInternalEmail(user.email);
  const phone = typeof user.phone === "string" && user.phone.trim() ? formatPhone(user.phone) : null;
  const email = !internalEmail && typeof user.email === "string" ? user.email : null;
  const username = typeof user.app_metadata?.username === "string" ? user.app_metadata.username : null;
  return {
    id: user.id,
    name: accountDisplayName(user as Parameters<typeof accountDisplayName>[0]),
    avatarUrl: avatarUrlOf(user),
    identifier: username ?? email ?? phone ?? user.id,
    role: effectiveRole,
    status,
    createdAt: user.created_at ?? "",
    lastSignInAt: user.last_sign_in_at ?? null,
  };
}

/** Role filter on the accounts page: a role key, or "none" for accounts without an effective role. */
export type DeveloperAccountRoleFilter = SystemRoleKey | "none";

export function isDeveloperAccountRoleFilter(value: string | undefined): value is DeveloperAccountRoleFilter {
  return value === "none" || (value !== undefined && (Object.keys(ROLE_BY_KEY) as string[]).includes(value));
}

export type DeveloperAccountFilter = Readonly<{ query?: string; role?: DeveloperAccountRoleFilter }>;

export type DeveloperAccountsPage = Readonly<{
  page: number;
  /** Known when the full directory was read (always, for the counts); null when it could not be read. */
  pages: number | null;
  accounts: DeveloperAccount[];
  hasNext: boolean;
  /** Accounts in the system, and per role ("none": no effective role); null when the directory could not be read. */
  totals: Readonly<{ all: number; matching: number; byRole: Readonly<Record<DeveloperAccountRoleFilter, number>> }> | null;
}>;

/**
 * System accounts for the Developer (read-only). Counts and filtering come
 * from the slim account directory (one call, no full Auth records). Without a
 * filter the page is read from Auth as before (newest first); with a search or
 * role filter the matches are sorted by name and only the shown page's Auth
 * records are read, for their dates.
 */
export async function loadDeveloperAccounts(pageNumber: number, filter: DeveloperAccountFilter = {}): Promise<DeveloperAccountsPage> {
  const page = Number.isInteger(pageNumber) && pageNumber >= 1 ? Math.min(pageNumber, 100_000) : 1;
  const client = createSupabaseAdminClient();
  const query = (filter.query ?? "").trim().toLowerCase().slice(0, 100);
  const filtered = Boolean(query || filter.role);

  const directory = await loadAccounts(client).catch(() => null);
  const directoryAccounts = directory?.map((row) => toDeveloperAccount(row)) ?? null;
  const byRole = Object.fromEntries([...Object.keys(ROLE_BY_KEY), "none"].map((key) => [key, 0])) as Record<DeveloperAccountRoleFilter, number>;
  for (const account of directoryAccounts ?? []) byRole[account.role ?? "none"] += 1;

  if (!filtered) {
    // Exactly one page: asking for one more made Auth start the next page one account too late, so it was never shown.
    const { data, error } = await client.auth.admin.listUsers({ page, perPage: USERS_PER_PAGE });
    if (error) throw new Error(`Could not list Supabase accounts (${error.code ?? error.status ?? "unknown"})`);
    const total = directoryAccounts?.length ?? null;
    return {
      page,
      pages: total === null ? null : Math.max(1, Math.ceil(total / USERS_PER_PAGE)),
      accounts: data.users.map((user) => toDeveloperAccount(user)),
      hasNext: page * USERS_PER_PAGE < (total ?? data.total),
      totals: total === null ? null : { all: total, matching: total, byRole },
    };
  }

  if (!directoryAccounts || !directory) throw new Error("Could not read the account directory");
  const emails = new Map(directory.map((row) => [row.id, (row.email ?? "").toLowerCase()]));
  const matches = directoryAccounts
    .filter((account) => !filter.role || (account.role ?? "none") === filter.role)
    .filter((account) => !query || [account.name ?? "", account.identifier, isInternalEmail(emails.get(account.id)) ? "" : emails.get(account.id) ?? ""]
      .some((value) => value.toLowerCase().includes(query)))
    .sort((a, b) => (a.name ?? a.identifier).localeCompare(b.name ?? b.identifier, "ar"));
  const pages = Math.max(1, Math.ceil(matches.length / USERS_PER_PAGE));
  const shown = matches.slice((page - 1) * USERS_PER_PAGE, page * USERS_PER_PAGE);
  // Dates live only in the full Auth record: read it for the shown accounts only.
  const details = await Promise.all(shown.map((account) => client.auth.admin.getUserById(account.id).then((result) => result.data.user, () => null)));
  return {
    page,
    pages,
    accounts: shown.map((account, index) => {
      const user = details[index];
      return user ? toDeveloperAccount(user) : account;
    }),
    hasNext: page < pages,
    totals: { all: directoryAccounts.length, matching: matches.length, byRole },
  };
}

export type DeveloperActivityFilter = "all" | "logins" | "failures" | "security";

/** Audit activity for the Developer. `role` narrows to events by that role (the audit query validates it). */
export async function loadDeveloperActivity(developer: { id: string }, params: { page?: number; filter?: DeveloperActivityFilter; role?: SystemRoleKey }): Promise<AuditPage> {
  const page = Number.isInteger(params.page) && (params.page ?? 0) >= 1 ? Math.min(params.page!, 100_000) : 1;
  const from = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString();
  const viewer = { actor: developerActor(developer), request: getAuditRequestContext(await headers()) };
  const reader = getAuditReader();
  const query: AuditQuery = { from, page, pageSize: 25, ...(params.role ? { actorRole: ROLE_BY_KEY[params.role] } : {}) };
  switch (params.filter ?? "all") {
    case "logins": return reader.loginHistory(viewer, query);
    case "failures": return reader.failedLogins(viewer, query);
    case "security": return reader.securityEvents(viewer, query);
    default: return reader.search(viewer, query);
  }
}

export async function loadDeveloperActorNames(records: { actorUserId: string | null }[]): Promise<Record<string, string>> {
  const wanted = new Set(records.flatMap((record) => record.actorUserId ? [record.actorUserId] : []));
  if (wanted.size === 0) return {};
  const accounts = await loadAccounts(createSupabaseAdminClient(), { ids: [...wanted] }).catch(() => null);
  if (!accounts) return {};
  const names: Record<string, string> = {};
  for (const account of accounts) {
    names[account.id] = accountLabel(account, account.id.slice(0, 8));
  }
  return names;
}

export function isDeveloperActivityFilter(value: string | undefined): value is DeveloperActivityFilter {
  return value === "all" || value === "logins" || value === "failures" || value === "security";
}

export function isAuditStoreMissing(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  return code === "42P01" || code === "PGRST205" || code === "PGRST204";
}


/** Plan quotas the health checks compare against: `SUPABASE_PLAN=pro` after an upgrade; Free otherwise. */
function planLimits(): PlanLimits {
  return process.env.SUPABASE_PLAN === "pro" ? PLAN_LIMITS.pro : PLAN_LIMITS.free;
}

/**
 * One health snapshot: `developer_system_metrics()` read with the service
 * role, timed from this server. A failed read is "disconnected" with the
 * error code, never a guessed value. Callers verify the Developer account.
 */
export async function loadSystemHealth(fresh = false, now: () => number = Date.now): Promise<SystemHealth> {
  const started = now();
  try {
    // The connection to Google is checked at the same time and is not part of the measured time.
    const google = translationConnected(fresh);
    const { data, error } = await createSupabaseAdminClient().rpc("developer_system_metrics");
    const latencyMs = Math.round(now() - started);
    if (error || !data) return evaluateHealth(null, { latencyMs: null, error: error?.code ?? "empty", limits: planLimits(), now: now(), translation: false });
    return evaluateHealth(data as SystemMetrics, { latencyMs, error: null, limits: planLimits(), translation: await google, now: now() });
  } catch (error) {
    const code = error instanceof Error ? error.name : "unknown";
    return evaluateHealth(null, { latencyMs: null, error: code, limits: planLimits(), now: now(), translation: false });
  }
}
