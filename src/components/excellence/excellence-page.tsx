import "server-only";
import { Suspense, type ReactNode } from "react";
import { AppealsCard } from "@/components/admin/appeals-card";
import { listOpenAppeals, reportAppealError } from "@/features/appeals/server";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { SAUDI_TIME_ZONE } from "@/components/fleet/format";
import type { CurrentUser } from "@/features/auth/session";
import { loadBranchExcellence, reportExcellenceError } from "@/features/excellence/server";
import { hasPermission } from "@/features/auth/permissions";
import { loadBranchOptions } from "@/features/branches/server";
import type { Locale } from "@/i18n/config";
import type { BranchOption } from "@/data/branch-directory";
import type { Messages } from "@/i18n/types";
import { ExcellenceBoard } from "./excellence-board";
import { ExcellenceTabs } from "./excellence-tabs";
import { Card } from "@/components/layout/card";
import { TranslatedContent } from "@/components/i18n/translated-content";

/**
 * Loads the excellence dashboard for the signed-in Worker's own branch. The
 * branch is the server-held `app_metadata.branch_id`, never a value from the
 * request, so a Worker can never load another branch's rankings.
 */
export async function ExcellencePage({ locale, messages, user }: Readonly<{ locale: Locale; messages: Messages; user: CurrentUser }>) {
  const copy = messages.excellence.board;
  if (!user.branchId) return <TranslatedContent locale={locale}><ExcellenceMessage messages={messages} title={copy.noBranchTitle} description={copy.noBranchDescription} /></TranslatedContent>;
  return <TranslatedContent locale={locale}><LoadedBoard locale={locale} messages={messages} viewerId={user.id} branchId={user.branchId} /></TranslatedContent>;
}

/** The page's address: its tab, and the board's branch. */
export type ExcellenceQuery = Readonly<{ tab?: string; branch?: string }>;

/**
 * The Admin's page (user requests 2026-12-23): the board of every branch together, or the one chosen in the
 * address; and the Workers' re-evaluation requests as its second tab. Only the open tab is loaded.
 */
export async function AdminExcellencePage({ locale, messages, user, query }: Readonly<{ locale: Locale; messages: Messages; user: CurrentUser & { role: NonNullable<CurrentUser["role"]> }; query: ExcellenceQuery }>) {
  const copy = messages.excellence.board;
  if (!hasPermission(user.role, "excellence:view-all")) return null;
  const decides = hasPermission(user.role, "appeals:decide");
  const active = decides && query.tab === "requests" ? "requests" : "board";
  const tabs = decides ? <ExcellenceTabs messages={messages} userId={user.id} role={user.role} active={active} /> : null;
  if (active === "requests") {
    const { description, loading } = messages.appeals.queue;
    return (
      <TranslatedContent locale={locale}>
        <>
          <DashboardHeader title={copy.title} description={description} messages={messages} showControls={false} showHeaderImage={false} />
          {tabs}
          <Suspense fallback={<Card as="article" span aria-busy="true"><div className="empty-state centered" role="status"><strong>{loading}</strong></div></Card>}>
            <OpenRequests locale={locale} messages={messages} />
          </Suspense>
        </>
      </TranslatedContent>
    );
  }
  const branches = await loadBranchOptions();
  if (!branches.ok) return <TranslatedContent locale={locale}><ExcellenceMessage messages={messages} title={copy.title} description={copy.loadError} tabs={tabs} /></TranslatedContent>;
  const branchId = branches.options.find((option) => option.id === query.branch)?.id ?? null;
  return <TranslatedContent locale={locale}><LoadedBoard locale={locale} messages={messages} viewerId={user.id} branchId={branchId} branches={branches.options} tabs={tabs} /></TranslatedContent>;
}

async function OpenRequests({ locale, messages }: Readonly<{ locale: Locale; messages: Messages }>) {
  const requests = await listOpenAppeals().catch((error: unknown) => { reportAppealError("admin-page", error); return null; });
  return <AppealsCard locale={locale} messages={messages} appeals={requests} />;
}

function ExcellenceMessage({ messages, title, description, tabs }: Readonly<{ messages: Messages; title: string; description: string; tabs?: ReactNode }>) {
  const copy = messages.excellence.board;
  return (
    <>
      <DashboardHeader title={copy.title} description={copy.description} messages={messages} showControls={false} showHeaderImage={false} />
      {tabs}
      <Card aria-labelledby="excellence-message-title"><div className="empty-state centered">
          <strong id="excellence-message-title">{title}</strong>
          <p>{description}</p>
        </div></Card>
    </>
  );
}

/** `branches`: the branches the Admin can choose from; absent for a Worker, who has only their own. */
async function LoadedBoard({ locale, messages, viewerId, branchId, branches, tabs }: Readonly<{ locale: Locale; messages: Messages; viewerId: string; branchId: string | null; branches?: readonly BranchOption[]; tabs?: ReactNode }>) {
  const copy = messages.excellence.board;
  const now = Date.parse(new Date().toISOString());
  const data = await loadBranchExcellence(branchId, now, locale).catch((error: unknown) => {
    reportExcellenceError("board", error);
    return null;
  });
  if (!data) return <ExcellenceMessage messages={messages} title={copy.title} description={copy.loadError} tabs={tabs} />;

  const monthLabel = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: SAUDI_TIME_ZONE }).format(now);
  const dayLabel = new Intl.DateTimeFormat(locale, { weekday: "long", day: "numeric", month: "long", timeZone: SAUDI_TIME_ZONE }).format(now);

  return (
    <ExcellenceBoard
      locale={locale}
      messages={messages}
      branchId={branchId}
      branches={branches}
      branchName={data.branchName}
      viewerId={viewerId}
      board={data.board}
      updatedAt={data.updatedAt}
      monthLabel={monthLabel}
      dayLabel={dayLabel}
      tabs={tabs}
    />
  );
}
