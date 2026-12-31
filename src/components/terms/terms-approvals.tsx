"use client";

import { useRouter } from "@/components/offline/router";
import { useContentText } from "@/components/i18n/content-text";
import { fill, SAUDI_TIME_ZONE } from "@/components/fleet/format";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { Card } from "@/components/layout/card";
import { useLiveUpdates } from "@/components/layout/live-updates";
import { refreshPage } from "@/components/layout/page-refresh";
import { TabbedCard } from "@/components/layout/tabs";
import { approvalPercent, type ApprovalRow, type TermsApprovals } from "@/features/terms/approvals";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

const REFRESH_MS = 30_000;
const ICONS = {
  total: "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21v-1a6 6 0 0 1 12 0v1M16 4a4 4 0 0 1 0 7M18 15a6 6 0 0 1 4 5v1",
  agreed: "m5 12.5 4.5 4.5L19 7.5",
  waiting: "M12 7v5l3 2M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z",
  percent: "M19 5 5 19M7.5 10a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM16.5 19a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z",
} as const;

/** The accounts in two groups, with how far the agreement to the current terms has come. */
export function TermsApprovalsView({ locale, messages, data }: Readonly<{ locale: Locale; messages: Messages; data: TermsApprovals | null }>) {
  const copy = messages.terms.approvals;
  const tx = useContentText();
  const router = useRouter();
  useLiveUpdates(["accounts"], () => refreshPage(() => router.refresh()), { baseMs: REFRESH_MS, liveMs: REFRESH_MS });
  const header = <DashboardHeader title={copy.title} description={fill(copy.description, { version: data?.version ?? "—" })} messages={messages} showControls={false} showHeaderImage={false} />;
  if (!data) return <>{header}<Card as="article" span><div className="empty-state centered" role="status"><strong>{copy.error}</strong></div></Card></>;

  const number = new Intl.NumberFormat(locale);
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: SAUDI_TIME_ZONE });
  const total = data.agreed.length + data.waiting.length;
  const percent = approvalPercent(data.agreed.length, total);
  const complete = total > 0 && data.waiting.length === 0;
  const stats = [
    { key: "total", tone: "tone-info", value: number.format(total) },
    { key: "agreed", tone: "tone-success", value: number.format(data.agreed.length) },
    { key: "waiting", tone: data.waiting.length > 0 ? "tone-danger" : "tone-success", value: number.format(data.waiting.length) },
    { key: "percent", tone: complete ? "tone-success" : "tone-warning", value: new Intl.NumberFormat(locale, { style: "percent" }).format(percent / 100) },
  ] as const;

  const table = (rows: readonly ApprovalRow[], agreed: boolean) => rows.length === 0
    ? <div className="empty-state centered"><strong>{agreed ? copy.noneAgreed : copy.done}</strong></div>
    : (
      <div className="table-scroll table-cards">
        <table className="developer-table terms-table">
          <thead><tr>
            <th scope="col">{copy.columns.name}</th><th scope="col">{copy.columns.username}</th><th scope="col">{copy.columns.role}</th><th scope="col">{copy.columns.branch}</th>
            {agreed ? <><th scope="col">{copy.columns.acceptedAt}</th><th scope="col">{copy.columns.version}</th></> : <><th scope="col">{copy.columns.state}</th><th scope="col">{copy.columns.seenAt}</th></>}
          </tr></thead>
          <tbody>{rows.map((row) => (
            <tr key={row.id}>
              <td data-label={copy.columns.name}><strong>{row.name ?? "—"}</strong></td>
              <td data-label={copy.columns.username}><bdi dir="ltr">{row.username ?? "—"}</bdi></td>
              <td data-label={copy.columns.role}><span className="status sm no-dot tone-info">{messages.navigation.roles[row.role]}</span></td>
              <td data-label={copy.columns.branch}>{row.branch ? tx(row.branch) : <span className="cell-muted">{copy.noBranch}</span>}</td>
              {agreed
                ? <><td data-label={copy.columns.acceptedAt}>{date.format(new Date(row.acceptedAt!))}</td><td data-label={copy.columns.version}><bdi dir="ltr">{data.version}</bdi></td></>
                : <><td data-label={copy.columns.state}><span className="status sm tone-danger">{copy.notAgreed}</span></td><td data-label={copy.columns.seenAt}>{row.seenAt ? date.format(new Date(row.seenAt)) : <span className="cell-muted">{copy.never}</span>}</td></>}
            </tr>
          ))}</tbody>
        </table>
      </div>
    );

  return (
    <>
      {header}
      <section className="stat-grid fleet-stat-grid span-all" aria-label={copy.title}>
        {stats.map((stat) => (
          <article className={`stat-card with-icon ${stat.tone}`} data-stat={stat.key} key={stat.key}>
            <span className="icon-tile" aria-hidden="true"><svg viewBox="0 0 24 24"><path d={ICONS[stat.key]} /></svg></span>
            <span className="stat-label">{copy.stats[stat.key]}</span>
            <strong className="stat-value" dir="ltr">{stat.value}</strong>
          </article>
        ))}
      </section>
      {data.scope !== "all" ? <p className="notice tone-warning terms-scope" role="status">{data.scope === "off" ? copy.off : fill(copy.trial, { count: number.format(data.asked) })}</p> : null}
      <TabbedCard
        as="article" kind="page" span id="terms-approvals" titleId="terms-approvals-title" title={copy.listTitle} aria-labelledby="terms-approvals-title" tabsLabel={copy.title}
        tabs={[
          { key: "agreed", label: copy.tabs.agreed, count: number.format(data.agreed.length), content: table(data.agreed, true) },
          { key: "waiting", label: copy.tabs.waiting, count: number.format(data.waiting.length), content: table(data.waiting, false) },
        ]}
        footer={data.left.closed + data.left.noRole > 0 ? <p className="terms-left">{fill(copy.left, { closed: number.format(data.left.closed), noRole: number.format(data.left.noRole) })}</p> : null}
      />
    </>
  );
}
