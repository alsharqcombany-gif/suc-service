import Link from "next/link";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import type { AuditPage } from "@/features/audit/store";
import type { AuditRecord } from "@/features/audit/types";
import type { DeveloperAccount, DeveloperActivityFilter, DeveloperSystemSummary } from "@/features/developer/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import type { SystemHealth } from "@/features/developer/health";
import { SystemHealthPanel } from "./system-health-panel";

type CommonProps = Readonly<{ locale: Locale; messages: Messages }>;

export function DeveloperOverview({ locale, messages, summary, health }: CommonProps & { summary: DeveloperSystemSummary; health: SystemHealth }) {
  const copy = messages.developerPage;
  const numberFormat = new Intl.NumberFormat(locale);
  const status = (value: boolean) => <span className={`status sm ${value ? "tone-success" : "tone-warning"}`}>{value ? copy.connected : copy.unavailable}</span>;
  const auditStatus = summary.auditMode === "memory" ? copy.memoryOnly : status(summary.auditConnected && summary.auditMode === "database");
  return <>
    <DashboardHeader title={copy.overviewTitle} description={copy.overviewDescription} messages={messages} showControls={false} showHeaderImage={false} />
    <SystemHealthPanel locale={locale} messages={messages} initial={health} />
    <section className="panel developer-system-panel" aria-labelledby="developer-system-title">
      <header className="panel-head"><div className="panel-title"><h2 id="developer-system-title">{copy.statusTitle}</h2></div></header>
      <dl className="developer-system-grid">
        <SystemValue label={copy.versionLabel} value={summary.version} />
        <SystemValue label={copy.runtimeLabel} value={summary.runtime} />
        <SystemValue label={copy.localesLabel} value={summary.locales.join(" · ")} />
        <SystemValue label={copy.rolesLabel} value={numberFormat.format(summary.roles.length)} />
        <SystemValue label={copy.permissionsLabel} value={numberFormat.format(summary.roles.find((role) => role.key === "developer")?.permissionCount ?? 0)} />
        <div className="developer-system-item"><dt>{copy.authLabel}</dt><dd>{status(summary.authConnected)}</dd></div>
        <div className="developer-system-item"><dt>{copy.auditLabel}</dt><dd>{auditStatus}</dd></div>
        <SystemValue label={copy.retentionLabel} value={copy.retentionDays} />
      </dl>
    </section>

    <section className="content-grid developer-overview-grid">
      <article className="panel developer-role-panel">
        <header className="panel-head"><div className="panel-title"><h2>{copy.accessTitle}</h2><p>{copy.accessDescription}</p></div></header>
        <div className="table-scroll table-cards developer-table-wrap"><table className="developer-table developer-permissions-table">
          <thead><tr><th scope="col">{copy.roleColumn}</th><th scope="col">{copy.permissionsLabel}</th></tr></thead>
          <tbody>{summary.roles.map((role) => <tr key={role.key}><th scope="row">{role.label}</th><td className="cell-wide" data-label={copy.permissionsLabel}><div className="developer-permission-list">{role.permissions.map((permission) => <code key={permission}>{permission}</code>)}</div></td></tr>)}</tbody>
        </table></div>
      </article>
      <article className="panel developer-recent-panel">
        <header className="panel-head"><div className="panel-title"><h2>{messages.navigation.developerPages.activity}</h2><p>{messages.developerPage.activityDescription}</p></div>
          <Link className="btn secondary sm" href={`/activity`}>{messages.navigation.developerPages.activity}</Link>
        </header>
        {summary.recentActivity?.items.length ? <ActivityList records={summary.recentActivity.items} actorNames={summary.actorNames} locale={locale} messages={messages} /> : (
          <div className="empty-state centered developer-empty"><strong>{summary.auditConnected ? copy.activityEmpty : copy.activityError}</strong>
            {!summary.auditConnected ? <p>{copy.activityNotConfigured}</p> : null}
          </div>
        )}
      </article>
    </section>
  </>;
}

export function DeveloperUsers({ locale, messages, page, accounts, hasNext, unavailable }: CommonProps & {
  page: number;
  accounts: DeveloperAccount[];
  hasNext: boolean;
  unavailable: boolean;
}) {
  const copy = messages.developerPage;
  const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  return <>
    <DashboardHeader title={copy.usersTitle} description={copy.usersDescription} messages={messages} showControls={false} showHeaderImage={false} />
    <section className="panel developer-list-panel" aria-labelledby="developer-users-title">
      <header className="panel-head"><div className="panel-title"><h2 id="developer-users-title">{copy.userCount}</h2></div>
        {!unavailable ? <span className="status tone-brand">{new Intl.NumberFormat(locale).format(accounts.length)}</span> : null}
      </header>
      {unavailable ? <div className="empty-state centered developer-empty" role="alert"><strong>{copy.usersError}</strong></div>
        : accounts.length === 0 ? <div className="empty-state centered developer-empty"><strong>{copy.usersEmpty}</strong></div>
          : <div className="table-scroll table-cards developer-table-wrap"><table className="developer-table developer-users-table">
            <thead><tr><th scope="col">{copy.userName}</th><th scope="col">{copy.userIdentifier}</th><th scope="col">{copy.userRole}</th><th scope="col">{copy.userStatus}</th><th scope="col">{copy.joinedAt}</th><th scope="col">{copy.lastSignIn}</th></tr></thead>
            <tbody>{accounts.map((account) => {
              const statusLabel = copy.accountStatuses[account.status];
              const statusTone = account.status === "active" ? "tone-success" : account.status === "pending" ? "tone-warning" : "tone-neutral";
              return <tr key={account.id}>
                <td data-label={copy.userName}>{account.name ?? copy.unknownUser}</td>
                <td data-label={copy.userIdentifier} title={account.id}>{account.identifier}</td>
                <td data-label={copy.userRole}>{account.role ? messages.navigation.roles[account.role] : "—"}</td>
                <td data-label={copy.userStatus}><span className={`status sm ${statusTone}`}>{statusLabel}</span></td>
                <td data-label={copy.joinedAt}>{dateFormat.format(new Date(account.createdAt))}</td>
                <td data-label={copy.lastSignIn}>{account.lastSignInAt ? dateFormat.format(new Date(account.lastSignInAt)) : "—"}</td>
              </tr>;
            })}</tbody>
          </table></div>}
      {!unavailable ? <nav className="developer-pagination" aria-label={copy.usersTitle}>
        <span>{copy.pageNumber.replace("{page}", new Intl.NumberFormat(locale).format(page))}</span>
        <div>{page > 1 ? <Link className="btn secondary sm" href={`/users?page=${page - 1}`}>{copy.previous}</Link> : null}
          {hasNext ? <Link className="btn secondary sm" href={`/users?page=${page + 1}`}>{copy.next}</Link> : null}</div>
      </nav> : null}
    </section>
  </>;
}

export function DeveloperActivity({ locale, messages, page, filter, data, actorNames, unavailable, notConfigured }: CommonProps & {
  page: number;
  filter: DeveloperActivityFilter;
  data: AuditPage | null;
  actorNames: Record<string, string>;
  unavailable: boolean;
  notConfigured: boolean;
}) {
  const copy = messages.developerPage;
  const filters: DeveloperActivityFilter[] = ["all", "logins", "failures", "security"];
  return <>
    <DashboardHeader title={copy.activityTitle} description={copy.activityDescription} messages={messages} showControls={false} showHeaderImage={false} />
    <section className="panel developer-list-panel" aria-labelledby="developer-activity-title">
      <header className="panel-head"><div className="panel-title"><h2 id="developer-activity-title">{copy.activityTitle}</h2>
        {data ? <p>{copy.activityCount.replace("{count}", new Intl.NumberFormat(locale).format(data.total))}</p> : null}
      </div></header>
      <nav className="developer-activity-filters" aria-label={copy.activityTitle}>
        {filters.map((key) => <Link key={key} className={`chip${filter === key ? " is-active" : ""}`} aria-current={filter === key ? "page" : undefined} href={`/activity?filter=${key}`}>
          {copy.activityFilters[key]}
        </Link>)}
      </nav>
      {unavailable ? <div className="empty-state centered developer-empty" role="alert"><strong>{notConfigured ? copy.activityNotConfigured : copy.activityError}</strong></div>
        : data?.items.length ? <ActivityTable records={data.items} actorNames={actorNames} locale={locale} messages={messages} />
          : <div className="empty-state centered developer-empty"><strong>{copy.activityEmpty}</strong></div>}
      {!unavailable && data ? <nav className="developer-pagination" aria-label={copy.activityTitle}>
        <span>{copy.pageNumber.replace("{page}", new Intl.NumberFormat(locale).format(page))}</span>
        <div>{page > 1 ? <Link className="btn secondary sm" href={`/activity?page=${page - 1}&filter=${filter}`}>{copy.previous}</Link> : null}
          {page * data.pageSize < data.total ? <Link className="btn secondary sm" href={`/activity?page=${page + 1}&filter=${filter}`}>{copy.next}</Link> : null}
        </div>
      </nav> : null}
    </section>
  </>;
}

function SystemValue({ label, value }: Readonly<{ label: string; value: string }>) {
  return <div className="developer-system-item"><dt>{label}</dt><dd>{value}</dd></div>;
}

function ActivityList({ records, actorNames, locale, messages }: CommonProps & { records: AuditRecord[]; actorNames: Record<string, string> }) {
  const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  return <ol className="developer-activity-list">{records.map((record) => <li key={record.id}>
    <ActivitySummary record={record} actorNames={actorNames} messages={messages} />
    <time dateTime={record.occurredAt}>{dateFormat.format(new Date(record.occurredAt))}</time>
  </li>)}</ol>;
}

function ActivityTable({ records, actorNames, locale, messages }: CommonProps & { records: AuditRecord[]; actorNames: Record<string, string> }) {
  const copy = messages.developerPage;
  const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  return <div className="table-scroll table-cards developer-table-wrap"><table className="developer-table developer-activity-table">
    <thead><tr><th scope="col">{copy.actorColumn}</th><th scope="col">{copy.actionColumn}</th><th scope="col">{copy.timeColumn}</th><th scope="col">{copy.ipColumn}</th><th scope="col">{copy.deviceColumn}</th><th scope="col">{copy.outcomeColumn}</th></tr></thead>
    <tbody>{records.map((record) => <tr key={record.id}>
      <td data-label={copy.actorColumn}><ActivitySummary record={record} actorNames={actorNames} messages={messages} /></td>
      <td data-label={copy.actionColumn}>{activityAction(record, copy.actionLabels)}</td>
      <td data-label={copy.timeColumn}>{dateFormat.format(new Date(record.occurredAt))}</td>
      <td data-label={copy.ipColumn} dir="ltr">{record.ipAddress ?? "—"}</td>
      <td data-label={copy.deviceColumn}>{[record.device?.browser, record.device?.os].filter(Boolean).join(" · ") || "—"}</td>
      <td data-label={copy.outcomeColumn}><span className={`status sm ${record.outcome === "success" ? "tone-success" : "tone-warning"}`}>{record.outcome === "success" ? copy.success : copy.failure}</span></td>
    </tr>)}</tbody>
  </table></div>;
}

function ActivitySummary({ record, actorNames, messages }: Pick<CommonProps, "messages"> & { record: AuditRecord; actorNames: Record<string, string> }) {
  const actor = record.actorUserId
    ? `${actorNames[record.actorUserId] ?? record.actorUserId.slice(0, 8)} · ${record.actorRole ?? ""}`
    : messages.developerPage.anonymous;
  return <span className="developer-activity-actor" title={record.actorUserId ?? undefined}>{actor}</span>;
}

function activityAction(record: AuditRecord, labels: Messages["developerPage"]["actionLabels"]) {
  const labelByAction: Record<string, string> = {
    "auth.login.succeeded": labels.loginSucceeded,
    "auth.login.failed": labels.loginFailed,
    "auth.logout": labels.logout,
    "auth.account.activated": labels.accountActivated,
    "approval.approved": labels.approvalApproved,
    "approval.rejected": labels.approvalRejected,
    "security.privileged_access": labels.privilegedAccess,
    "security.access_denied": labels.accessDenied,
    "audit.logs_viewed": labels.auditViewed,
  };
  return labelByAction[record.action] ?? record.action;
}
