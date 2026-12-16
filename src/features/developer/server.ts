import "server-only";
import packageJson from "../../../package.json";
import { auditStorageMode, getAuditReader, getAuditRequestContext, type AuditStorageMode } from "@/features/audit/server";
import type { AuditPage } from "@/features/audit/store";
import { headers } from "next/headers";
import { isInternalEmail } from "@/features/registration/model";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { ROLE_BY_KEY, SYSTEM_ROLES, type SystemRoleKey } from "@/lib/roles";
import { ROLE_PERMISSIONS } from "@/features/auth/permissions";
import { resolveAccountStatus } from "@/features/auth/accounts";
import { resolveEffectiveRole } from "@/features/auth/permissions";
import type { AuditActor } from "@/features/audit/types";
import type { AuditQuery } from "@/features/audit/validation";
import { accountDisplayName, accountLabel } from "@/features/auth/display-name";
import { loadAccounts } from "@/features/auth/account-directory";
import { evaluateHealth, PLAN_LIMITS, type PlanLimits, type SystemHealth, type SystemMetrics } from "./health";

const USERS_PER_PAGE = 50;

export type DeveloperAccount = Readonly<{
  id: string;
  name: string | null;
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
  roles: readonly { key: SystemRoleKey; label: string; permissions: readonly string[]; permissionCount: number }[];
  authConnected: boolean;
  auditConnected: boolean;
  auditMode: AuditStorageMode;
  recentActivity: AuditPage | null;
  actorNames: Record<string, string>;
}>;

function developerActor(user: { id: string }): AuditActor {
  return { type: "user", userId: user.id, role: "Developer" };
}

export async function loadDeveloperSystemSummary(developer: { id: string }, roleLabels: Record<SystemRoleKey, string>): Promise<DeveloperSystemSummary> {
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
    recentActivity = await getAuditReader().search(viewer, { from: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString(), page: 1, pageSize: 6 });
    auditConnected = true;
    actorNames = await loadDeveloperActorNames(recentActivity.items).catch(() => ({}));
  } catch {
    auditConnected = false;
  }

  return {
    version: packageJson.version,
    runtime: process.version,
    locales: ["ar", "en", "hi", "ur"],
    roles: SYSTEM_ROLES.map((label) => {
      const key = (Object.keys(ROLE_BY_KEY) as SystemRoleKey[]).find((role) => ROLE_BY_KEY[role] === label)!;
      return { key, label: roleLabels[key], permissions: ROLE_PERMISSIONS[key], permissionCount: ROLE_PERMISSIONS[key].length };
    }),
    authConnected,
    auditConnected,
    auditMode: auditStorageMode(),
    recentActivity,
    actorNames,
  };
}

export async function loadDeveloperAccounts(pageNumber: number) {
  const page = Number.isInteger(pageNumber) && pageNumber >= 1 ? Math.min(pageNumber, 100_000) : 1;
  const { data, error } = await createSupabaseAdminClient().auth.admin.listUsers({ page, perPage: USERS_PER_PAGE + 1 });
  if (error) throw new Error("Could not list Supabase accounts");

  const accounts: DeveloperAccount[] = data.users.slice(0, USERS_PER_PAGE).map((user) => {
    const effectiveRole = resolveEffectiveRole(user, process.env.DEVELOPER_EMAIL);
    const status = user.banned_until && Date.parse(user.banned_until) > Date.now()
      ? "banned"
      : resolveAccountStatus(user.app_metadata);
    const internalEmail = isInternalEmail(user.email);
    const phone = typeof user.phone === "string" && user.phone.trim() ? user.phone.trim() : null;
    const email = !internalEmail && typeof user.email === "string" ? user.email : null;
    const username = typeof user.app_metadata?.username === "string" ? user.app_metadata.username : null;
    return {
      id: user.id,
      name: accountDisplayName(user),
      identifier: username ?? email ?? phone ?? user.id,
      role: effectiveRole,
      status,
      createdAt: user.created_at,
      lastSignInAt: user.last_sign_in_at ?? null,
    };
  });
  return { page, accounts, hasNext: data.users.length > USERS_PER_PAGE };
}

export type DeveloperActivityFilter = "all" | "logins" | "failures" | "security";

export async function loadDeveloperActivity(developer: { id: string }, params: { page?: number; filter?: DeveloperActivityFilter }): Promise<AuditPage> {
  const page = Number.isInteger(params.page) && (params.page ?? 0) >= 1 ? Math.min(params.page!, 100_000) : 1;
  const from = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString();
  const viewer = { actor: developerActor(developer), request: getAuditRequestContext(await headers()) };
  const reader = getAuditReader();
  const query: AuditQuery = { from, page, pageSize: 25 };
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
export async function loadSystemHealth(now: () => number = Date.now): Promise<SystemHealth> {
  const started = now();
  try {
    const { data, error } = await createSupabaseAdminClient().rpc("developer_system_metrics");
    const latencyMs = Math.round(now() - started);
    if (error || !data) return evaluateHealth(null, { latencyMs: null, error: error?.code ?? "empty", limits: planLimits(), now: now() });
    return evaluateHealth(data as SystemMetrics, { latencyMs, error: null, limits: planLimits(), now: now() });
  } catch (error) {
    const code = error instanceof Error ? error.name : "unknown";
    return evaluateHealth(null, { latencyMs: null, error: code, limits: planLimits(), now: now() });
  }
}
