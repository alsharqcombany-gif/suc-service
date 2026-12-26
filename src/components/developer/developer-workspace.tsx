import { Avatar } from "@/components/people/avatar";
import { initialsOf } from "@/components/admin/branch-people";
import Link from "next/link";
import type { ReactNode } from "react";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { fill } from "@/components/fleet/format";
import { ProgressiveList } from "@/components/layout/load-more";
import type { AuditPage } from "@/features/audit/store";
import type { AuditRecord } from "@/features/audit/types";
import type { DeveloperAccount, DeveloperAccountRoleFilter, DeveloperAccountsPage, DeveloperActivityFilter, DeveloperSystemSummary } from "@/features/developer/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import type { SystemHealth } from "@/features/developer/health";
import { ROLE_BY_KEY, type SystemRoleKey } from "@/lib/roles";
import { RecoveryCodeButton } from "./recovery-code";
import { SystemHealthPanel } from "./system-health-panel";
import { Card } from "@/components/layout/card";
import { SAUDI_TIME_ZONE } from "@/components/fleet/format";

type CommonProps = Readonly<{ locale: Locale; messages: Messages }>;

const ROLE_KEYS = Object.keys(ROLE_BY_KEY) as SystemRoleKey[];

/** The audit log stores role names ("Worker"); the page shows them in the reader's language. */
function roleLabel(role: string | null | undefined, messages: Messages): string | null {
  if (!role) return null;
  const key = ROLE_KEYS.find((candidate) => ROLE_BY_KEY[candidate] === role);
  return key ? messages.navigation.roles[key] : role;
}

/** Relative links keep the other filters; empty values are left out. */
function href(path: string, params: Record<string, string | number | null | undefined>) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== null && value !== undefined && value !== "") search.set(key, String(value));
  const text = search.toString();
  return text ? `${path}?${text}` : path;
}

/** Developer console home: live health first, then configuration, recent activity and the role/permission map. */
export function DeveloperOverview({ locale, messages, summary, health }: CommonProps & { summary: DeveloperSystemSummary; health: SystemHealth }) {
  const copy = messages.developerPage;
  const ui = copy.console;
  const numberFormat = new Intl.NumberFormat(locale);
  const status = (value: boolean) => <span className={`status sm ${value ? "tone-success" : "tone-warning"}`}>{value ? copy.connected : copy.unavailable}</span>;
  const auditStatus = summary.auditMode === "memory" ? <span className="status sm tone-warning">{copy.memoryOnly}</span> : status(summary.auditConnected && summary.auditMode === "database");
  return <>
    <DashboardHeader title={copy.overviewTitle} description={copy.overviewDescription} messages={messages} showControls={false} showHeaderImage={false} />
    <SystemHealthPanel locale={locale} messages={messages} initial={health} />

    <section className="content-grid developer-overview-grid">
      <Card as="article" className="developer-recent-panel" titleId="developer-recent-title" title={ui.activityRecentTitle} description={copy.activityDescription} actions={<Link className="text-link" href="/activity">{ui.viewAll} <span aria-hidden="true">{locale === "ar" || locale === "ur" ? "←" : "→"}</span></Link>} aria-labelledby="developer-recent-title">{summary.recentActivity?.items.length ? (
          <ProgressiveList className="developer-activity-list" id="developer-recent-list" pageSize={5} locale={locale} messages={messages}>
            {summary.recentActivity.items.map((record) => <ActivityRow key={record.id} record={record} actorNames={summary.actorNames} locale={locale} messages={messages} />)}
          </ProgressiveList>
        ) : (
          <div className="empty-state centered developer-empty"><strong>{summary.auditConnected ? copy.activityEmpty : copy.activityError}</strong>
            {!summary.auditConnected ? <p>{copy.activityNotConfigured}</p> : null}
          </div>
        )}</Card>

      <Card as="article" className="developer-system-panel" titleId="developer-system-title" title={ui.configTitle} description={copy.statusTitle} aria-labelledby="developer-system-title"><dl className="developer-config-list">
          <ConfigRow label={copy.authLabel}>{status(summary.authConnected)}</ConfigRow>
          <ConfigRow label={copy.auditLabel}>{auditStatus}</ConfigRow>
          <ConfigRow label={copy.retentionLabel}>{copy.retentionDays}</ConfigRow>
          <ConfigRow label={copy.versionLabel}><code>{summary.version}</code></ConfigRow>
          <ConfigRow label={copy.runtimeLabel}><code>{summary.runtime}</code></ConfigRow>
          <ConfigRow label={copy.localesLabel}>{summary.locales.join(" · ")}</ConfigRow>
          <ConfigRow label={copy.rolesLabel}>{numberFormat.format(summary.roles.length)}</ConfigRow>
          <ConfigRow label={copy.permissionsLabel}>{numberFormat.format(summary.roles.find((role) => role.key === "developer")?.permissionCount ?? 0)}</ConfigRow>
        </dl></Card>
    </section>

    <Card className="developer-role-panel" titleId="developer-roles-title" title={copy.accessTitle} description={<>{copy.accessDescription}{ui.permissionsHint}</>} aria-labelledby="developer-roles-title"><div className="developer-role-list">
        {summary.roles.map((role) => (
          <details key={role.key} className="developer-role">
            <summary>
              <strong>{role.label}</strong>
              <span className="status sm tone-neutral">{fill(ui.permissionsCount, { count: numberFormat.format(role.permissionCount) })}</span>
            </summary>
            <dl className="developer-permission-groups">
              {groupPermissions(role.permissions).map(([area, permissions]) => (
                <div key={area}>
                  <dt><code>{area}</code></dt>
                  <dd className="developer-permission-list">{permissions.map((permission) => <code key={permission}>{permission}</code>)}</dd>
                </div>
              ))}
            </dl>
          </details>
        ))}
      </div></Card>
  </>;
}

/** Permissions grouped by their area (the part before ":"), areas in alphabetical order. */
function groupPermissions(permissions: readonly string[]): [string, string[]][] {
  const groups = new Map<string, string[]>();
  for (const permission of permissions) {
    const area = permission.split(":")[0] ?? permission;
    groups.set(area, [...(groups.get(area) ?? []), permission]);
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
}

function ConfigRow({ label, children }: Readonly<{ label: string; children: ReactNode }>) {
  return <div className="developer-config-row"><dt>{label}</dt><dd>{children}</dd></div>;
}

/** Previous / "Page X of Y" / Next, shown above and below long tables. */
function Pagination({ label, page, pages, previous, next, locale, messages }: Readonly<{ label: string; page: number; pages: number | null; previous: string | null; next: string | null; locale: Locale; messages: Messages }>) {
  const copy = messages.developerPage;
  const number = new Intl.NumberFormat(locale);
  return (
    <nav className="developer-pagination" aria-label={label}>
      <span>{pages ? fill(copy.console.pageOf, { page: number.format(page), pages: number.format(pages) }) : copy.pageNumber.replace("{page}", number.format(page))}</span>
      <div>
        {previous ? <Link className="btn secondary sm" href={previous}>{copy.previous}</Link> : null}
        {next ? <Link className="btn secondary sm" href={next}>{copy.next}</Link> : null}
      </div>
    </nav>
  );
}

export function DeveloperUsers({ requests, locale, messages, page, pages, accounts, hasNext, totals, search, role, unavailable }: CommonProps & {
  /** People waiting: password recoveries to confirm and registration requests. */
  requests: ReactNode;
  page: number;
  pages: number | null;
  accounts: DeveloperAccount[];
  hasNext: boolean;
  totals: DeveloperAccountsPage["totals"];
  search: string;
  role: DeveloperAccountRoleFilter | null;
  unavailable: boolean;
}) {
  const copy = messages.developerPage;
  const ui = copy.console;
  const number = new Intl.NumberFormat(locale);
  const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: SAUDI_TIME_ZONE });
  const filtered = Boolean(search || role);
  const roleName = (key: DeveloperAccountRoleFilter) => (key === "none" ? ui.noRole : messages.navigation.roles[key]);
  const link = (nextPage: number) => href("/users", { page: nextPage > 1 ? nextPage : null, q: search, role });
  const pagination = !unavailable && (page > 1 || hasNext) ? (
    <Pagination label={copy.usersTitle} page={page} pages={pages} previous={page > 1 ? link(page - 1) : null} next={hasNext ? link(page + 1) : null} locale={locale} messages={messages} />
  ) : null;
  const roleFilters: DeveloperAccountRoleFilter[] = [...ROLE_KEYS, "none"];

  return <>
    <DashboardHeader title={copy.usersTitle} description={copy.usersDescription} messages={messages} showControls={false} showHeaderImage={false} />
    <div className="developer-requests">{requests}</div>

    {totals ? (
      <nav className="developer-role-chips" aria-label={ui.byRole}>
        <Link className={`chip${!role ? " is-active" : ""}`} aria-current={!role ? "page" : undefined} href={href("/users", { q: search })}>
          {ui.allRoles} <b>{number.format(totals.all)}</b>
        </Link>
        {roleFilters.filter((key) => totals.byRole[key] > 0).map((key) => (
          <Link key={key} className={`chip${role === key ? " is-active" : ""}`} aria-current={role === key ? "page" : undefined} href={href("/users", { q: search, role: key })}>
            {roleName(key)} <b>{number.format(totals.byRole[key])}</b>
          </Link>
        ))}
      </nav>
    ) : null}

    <Card kind="page" className="developer-list-panel" aria-labelledby="developer-users-title" titleId="developer-users-title" title={copy.usersTitle}
      description={totals ? fill(filtered ? ui.matchingAccounts : ui.totalAccounts, { count: number.format(filtered ? totals.matching : totals.all) }) : undefined}>
      <form className="developer-toolbar" action="/users" method="get" role="search" aria-label={ui.filtersLabel}>
        <label className="field developer-toolbar-search">
          <span className="sr-only">{ui.searchLabel}</span>
          <input className="input" type="search" name="q" defaultValue={search} placeholder={ui.searchPlaceholder} maxLength={100} autoComplete="off" />
        </label>
        <label className="field">
          <span className="sr-only">{ui.roleFilter}</span>
          <select className="select" name="role" defaultValue={role ?? ""}>
            <option value="">{ui.allRoles}</option>
            {roleFilters.map((key) => <option key={key} value={key}>{roleName(key)}</option>)}
          </select>
        </label>
        <button className="btn primary sm" type="submit">{ui.apply}</button>
        {filtered ? <Link className="btn secondary sm" href="/users">{ui.clear}</Link> : null}
      </form>{pagination}{unavailable ? <div className="empty-state centered developer-empty" role="alert"><strong>{copy.usersError}</strong></div>
        : accounts.length === 0 ? <div className="empty-state centered developer-empty"><strong>{copy.usersEmpty}</strong></div>
          : <div className="table-scroll table-cards developer-table-wrap"><table className="developer-table developer-users-table">
            <thead><tr><th scope="col">{copy.userName}</th><th scope="col">{copy.userRole}</th><th scope="col">{copy.userStatus}</th><th scope="col">{copy.joinedAt}</th><th scope="col">{copy.lastSignIn}</th><th scope="col">{copy.recovery.column}</th></tr></thead>
            <tbody>{accounts.map((account) => {
              const statusLabel = copy.accountStatuses[account.status];
              const statusTone = account.status === "active" ? "tone-success" : account.status === "pending" || account.status === "invited" ? "tone-warning" : account.status === "banned" ? "tone-danger" : "tone-neutral";
              return <tr key={account.id}>
                <td data-label={copy.userName}>
                  <span className="excellence-person">
                    <Avatar className="avatar sm" url={account.avatarUrl} fallback={initialsOf(account.name ?? account.identifier)} />
                    <span className="cell-primary"><strong>{account.name ?? copy.unknownUser}</strong><small dir="ltr" title={account.id}>{account.identifier}</small></span>
                  </span>
                </td>
                <td data-label={copy.userRole}>{account.role ? <span className="status sm no-dot tone-info">{messages.navigation.roles[account.role]}</span> : <span className="cell-muted">{ui.noRole}</span>}</td>
                <td data-label={copy.userStatus}><span className={`status sm ${statusTone}`}>{statusLabel}</span></td>
                <td data-label={copy.joinedAt} className="cell-muted">{account.createdAt ? dateFormat.format(new Date(account.createdAt)) : "—"}</td>
                <td data-label={copy.lastSignIn}>{account.lastSignInAt ? dateFormat.format(new Date(account.lastSignInAt)) : <span className="cell-muted">—</span>}</td>
                <td data-label={copy.recovery.column}>{account.status === "active" && account.role && account.role !== "developer"
                  ? <RecoveryCodeButton locale={locale} messages={messages} account={{ id: account.id, name: account.name ?? copy.unknownUser, identifier: account.identifier }} />
                  : <span className="cell-muted">—</span>}</td>
              </tr>;
            })}</tbody>
          </table></div>}{pagination}</Card>
  </>;
}

export function DeveloperActivity({ locale, messages, page, filter, role, data, actorNames, unavailable, notConfigured }: CommonProps & {
  page: number;
  filter: DeveloperActivityFilter;
  role: SystemRoleKey | null;
  data: AuditPage | null;
  actorNames: Record<string, string>;
  unavailable: boolean;
  notConfigured: boolean;
}) {
  const copy = messages.developerPage;
  const ui = copy.console;
  const filters: DeveloperActivityFilter[] = ["all", "logins", "failures", "security"];
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : null;
  const link = (nextPage: number) => href("/activity", { page: nextPage > 1 ? nextPage : null, filter: filter === "all" ? null : filter, role });
  const pagination = !unavailable && data && (page > 1 || page * data.pageSize < data.total) ? (
    <Pagination label={copy.activityTitle} page={page} pages={pages} previous={page > 1 ? link(page - 1) : null} next={page * data.pageSize < data.total ? link(page + 1) : null} locale={locale} messages={messages} />
  ) : null;

  return <>
    <DashboardHeader title={copy.activityTitle} description={copy.activityDescription} messages={messages} showControls={false} showHeaderImage={false} />
    <Card kind="page" className="developer-list-panel" aria-labelledby="developer-activity-title" titleId="developer-activity-title" title={copy.activityTitle}
      description={data ? copy.activityCount.replace("{count}", new Intl.NumberFormat(locale).format(data.total)) : undefined}>
      <div className="developer-toolbar">
        <nav className="developer-activity-filters" aria-label={copy.activityTitle}>
          {filters.map((key) => <Link key={key} className={`chip${filter === key ? " is-active" : ""}`} aria-current={filter === key ? "page" : undefined} href={href("/activity", { filter: key === "all" ? null : key, role })}>
            {copy.activityFilters[key]}
          </Link>)}
        </nav>
        <form className="developer-toolbar-inline" action="/activity" method="get" aria-label={ui.roleFilter}>
          {filter !== "all" ? <input type="hidden" name="filter" value={filter} /> : null}
          <label className="field">
            <span className="sr-only">{ui.roleFilter}</span>
            <select className="select" name="role" defaultValue={role ?? ""}>
              <option value="">{ui.allRoles}</option>
              {ROLE_KEYS.map((key) => <option key={key} value={key}>{messages.navigation.roles[key]}</option>)}
            </select>
          </label>
          <button className="btn primary sm" type="submit">{ui.apply}</button>
          {role ? <Link className="btn secondary sm" href={href("/activity", { filter: filter === "all" ? null : filter })}>{ui.clear}</Link> : null}
        </form>
      </div>{pagination}{unavailable ? <div className="empty-state centered developer-empty" role="alert"><strong>{notConfigured ? copy.activityNotConfigured : copy.activityError}</strong></div>
        : data?.items.length ? <ActivityTable records={data.items} actorNames={actorNames} locale={locale} messages={messages} />
          : <div className="empty-state centered developer-empty"><strong>{copy.activityEmpty}</strong></div>}{pagination}</Card>
  </>;
}

function ActivityRow({ record, actorNames, locale, messages }: CommonProps & { record: AuditRecord; actorNames: Record<string, string> }) {
  const copy = messages.developerPage;
  const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: SAUDI_TIME_ZONE });
  const failed = record.outcome !== "success";
  return (
    <div className="developer-activity-row">
      <span className={`developer-activity-dot ${failed ? "tone-danger" : "tone-success"}`} aria-hidden="true" />
      <div>
        <strong>{activityAction(record, copy.actionLabels)}</strong>
        <small><ActivityActor record={record} actorNames={actorNames} messages={messages} /></small>
      </div>
      <span className="developer-activity-meta">
        {failed ? <span className="status xs tone-danger">{copy.failure}</span> : null}
        <time dateTime={record.occurredAt}>{dateFormat.format(new Date(record.occurredAt))}</time>
      </span>
    </div>
  );
}

function ActivityTable({ records, actorNames, locale, messages }: CommonProps & { records: AuditRecord[]; actorNames: Record<string, string> }) {
  const copy = messages.developerPage;
  const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: SAUDI_TIME_ZONE });
  return <div className="table-scroll table-cards developer-table-wrap"><table className="developer-table developer-activity-table">
    <thead><tr><th scope="col">{copy.actionColumn}</th><th scope="col">{copy.actorColumn}</th><th scope="col">{copy.timeColumn}</th><th scope="col">{copy.console.sourceColumn}</th><th scope="col">{copy.outcomeColumn}</th></tr></thead>
    <tbody>{records.map((record) => {
      const failed = record.outcome !== "success";
      const device = [record.device?.browser, record.device?.os].filter(Boolean).join(" · ");
      return <tr key={record.id} className={failed ? "is-failure" : undefined}>
        <td data-label={copy.actionColumn}><strong>{activityAction(record, copy.actionLabels)}</strong></td>
        <td data-label={copy.actorColumn}><ActivityActor record={record} actorNames={actorNames} messages={messages} stacked /></td>
        <td data-label={copy.timeColumn} className="cell-muted">{dateFormat.format(new Date(record.occurredAt))}</td>
        <td data-label={copy.console.sourceColumn}>
          <span className="cell-primary"><span dir="ltr">{record.ipAddress ?? "—"}</span><small>{device || "—"}</small></span>
        </td>
        <td data-label={copy.outcomeColumn}><span className={`status sm ${failed ? "tone-danger" : "tone-success"}`}>{failed ? copy.failure : copy.success}</span></td>
      </tr>;
    })}</tbody>
  </table></div>;
}

/** The actor's name and role (in the reader's language), or "Unauthenticated". */
function ActivityActor({ record, actorNames, messages, stacked = false }: Pick<CommonProps, "messages"> & { record: AuditRecord; actorNames: Record<string, string>; stacked?: boolean }) {
  if (!record.actorUserId) return <span className="developer-activity-actor">{messages.developerPage.anonymous}</span>;
  const name = actorNames[record.actorUserId] ?? record.actorUserId.slice(0, 8);
  const role = roleLabel(record.actorRole, messages);
  if (stacked) return <span className="cell-primary developer-activity-actor" title={record.actorUserId}><strong>{name}</strong>{role ? <small>{role}</small> : null}</span>;
  return <span className="developer-activity-actor" title={record.actorUserId}>{[name, role].filter(Boolean).join(" · ")}</span>;
}

function activityAction(record: AuditRecord, labels: Messages["developerPage"]["actionLabels"]) {
  const labelByAction: Record<string, string> = {
    "auth.login.succeeded": labels.loginSucceeded,
    "auth.login.failed": labels.loginFailed,
    "auth.logout": labels.logout,
    "auth.password.recovery_code_created": labels.passwordRecoveryCode,
    "auth.password.recovery_code_failed": labels.passwordRecoveryFailed,
    "auth.password.recovery_code_accepted": labels.passwordRecoveryAccepted,
    "auth.password.recovery_confirmed": labels.passwordRecoveryConfirmed,
    "auth.password.reset_requested": labels.passwordResetRequested,
    "auth.password.reset_completed": labels.passwordReset,
    "auth.account.activated": labels.accountActivated,
    "approval.approved": labels.approvalApproved,
    "approval.rejected": labels.approvalRejected,
    "security.privileged_access": labels.privilegedAccess,
    "security.access_denied": labels.accessDenied,
    "audit.logs_viewed": labels.auditViewed,
  };
  return labelByAction[record.action] ?? record.action;
}
