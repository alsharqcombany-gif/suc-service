import "server-only";
import { getAuditReader, getAuditRequestContext } from "@/features/audit/server";
import type { AuditPage } from "@/features/audit/store";
import { headers } from "next/headers";
import { isInternalEmail } from "@/features/registration/model";
import { createSupabaseAdminClient, readProjectMetrics } from "@/lib/supabase/admin";
import { formatPhone } from "@/lib/phone";
import { ROLE_BY_KEY, type SystemRoleKey } from "@/lib/roles";
import { resolveAccountStatus } from "@/features/auth/accounts";
import { resolveEffectiveRole } from "@/features/auth/permissions";
import type { AuditActor } from "@/features/audit/types";
import type { AuditQuery } from "@/features/audit/validation";
import { accountDisplayName, accountLabel } from "@/features/auth/display-name";
import { avatarUrlOf } from "@/features/avatars/model";
import { loadAccounts } from "@/features/auth/account-directory";
import { translationConnected } from "@/features/translation/google";
import { evaluateHealth, PLAN_LIMITS, type PlanLimits, type PlanSource, type SystemHealth, type SystemMetrics } from "./health";
import { hostUsage, parseHostMetrics, type HostSample, type HostUsage } from "./host-metrics";
import { readSupabasePlan, type PlanAnswer } from "./supabase-plan";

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

/** Recent activity on the overview; `page` null: the audit log could not be read. */
export type DeveloperRecentActivity = Readonly<{ page: AuditPage | null; actorNames: Record<string, string> }>;

function developerActor(user: { id: string }): AuditActor {
  return { type: "user", userId: user.id, role: "Developer" };
}

/** The latest audit events of the last 90 days; null when the log could not be read. */
async function readRecentAudit(developer: { id: string }, pageSize: number): Promise<AuditPage | null> {
  try {
    const viewer = { actor: developerActor(developer), request: getAuditRequestContext(await headers()) };
    return await getAuditReader().search(viewer, { from: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString(), page: 1, pageSize });
  } catch {
    return null;
  }
}

export async function loadDeveloperRecentActivity(developer: { id: string }): Promise<DeveloperRecentActivity> {
  const page = await readRecentAudit(developer, RECENT_ACTIVITY_SIZE);
  return { page, actorNames: page ? await loadDeveloperActorNames(page.items).catch(() => ({})) : {} };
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


/** The plan rarely changes; "Check now" always asks again. A failed read is tried again sooner. */
const PLAN_READ_MS = 60 * 60_000;
const PLAN_FAILED_MS = 5 * 60_000;
let planRead: { until: number; answer: Promise<PlanAnswer> } | null = null;

/**
 * Plan quotas the health checks compare against, from Supabase itself (SUPABASE_ACCESS_TOKEN). While it cannot be
 * read, our own setting is used (`SUPABASE_PLAN`, Free without it) and `planSource` says so. Never rejects.
 */
async function loadPlan(fresh: boolean): Promise<{ limits: PlanLimits; planSource: PlanSource }> {
  if (fresh || !planRead || Date.now() >= planRead.until) {
    const answer = readSupabasePlan({ url: process.env.NEXT_PUBLIC_SUPABASE_URL, token: process.env.SUPABASE_ACCESS_TOKEN });
    const entry = { until: Date.now() + PLAN_FAILED_MS, answer };
    planRead = entry;
    void answer.then((read) => { if (read.plan) entry.until = Date.now() + PLAN_READ_MS; });
  }
  const { plan, source } = await planRead.answer;
  return { limits: PLAN_LIMITS[plan ?? (process.env.SUPABASE_PLAN === "pro" ? "pro" : "free")], planSource: source };
}

/** Several open pages share one reading: the metrics page is large (600 KB) and Supabase asks for about one a minute. */
const HOST_READ_MS = 20_000;
let hostRead: { until: number; answer: Promise<HostUsage | null> } | null = null;
let lastHost: { sample: HostSample; usage: HostUsage } | null = null;

/** The database server's processor, memory and disk; null when they cannot be read. Never rejects. */
function loadHost(): Promise<HostUsage | null> {
  if (hostRead && Date.now() < hostRead.until) return hostRead.answer;
  const answer = readProjectMetrics().then((text) => {
    const sample = text === null ? null : parseHostMetrics(text);
    if (!sample) return null;
    // Supabase renews the page about once a minute: the same reading again keeps its result.
    if (lastHost?.sample.at === sample.at) return lastHost.usage;
    lastHost = { sample, usage: hostUsage(sample, lastHost?.sample ?? null) };
    return lastHost.usage;
  }).catch(() => null);
  hostRead = { until: Date.now() + HOST_READ_MS, answer };
  return answer;
}

/**
 * One health snapshot: `developer_system_metrics()` read with the service
 * role, timed from this server. A failed read is "disconnected" with the
 * error code, never a guessed value. Callers verify the Developer account.
 */
export async function loadSystemHealth(fresh = false, now: () => number = Date.now): Promise<SystemHealth> {
  const started = now();
  // Google, the plan and the server's figures are asked at the same time and are not part of the measured time.
  const plan = loadPlan(fresh);
  const host = loadHost();
  try {
    const google = translationConnected(fresh);
    const { data, error } = await createSupabaseAdminClient().rpc("developer_system_metrics");
    const latencyMs = Math.round(now() - started);
    if (error || !data) return evaluateHealth(null, { latencyMs: null, error: error?.code ?? "empty", ...(await plan), now: now(), host: null, translation: false });
    return evaluateHealth(data as SystemMetrics, { latencyMs, error: null, ...(await plan), host: await host, translation: await google, now: now() });
  } catch (error) {
    const code = error instanceof Error ? error.name : "unknown";
    return evaluateHealth(null, { latencyMs: null, error: code, ...(await plan), now: now(), host: null, translation: false });
  }
}
