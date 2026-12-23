import "server-only";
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
import { Card } from "@/components/layout/card";

/**
 * Loads the excellence dashboard for the signed-in Worker's own branch. The
 * branch is the server-held `app_metadata.branch_id`, never a value from the
 * request, so a Worker can never load another branch's rankings.
 */
export async function ExcellencePage({ locale, messages, user }: Readonly<{ locale: Locale; messages: Messages; user: CurrentUser }>) {
  const copy = messages.excellence.board;
  if (!user.branchId) return <ExcellenceMessage messages={messages} title={copy.noBranchTitle} description={copy.noBranchDescription} />;
  return <LoadedBoard locale={locale} messages={messages} viewerId={user.id} branchId={user.branchId} />;
}

/** The Admin's dashboard (user request 2026-12-23): every branch together, or the one chosen in the address. */
export async function AdminExcellencePage({ locale, messages, user, branch }: Readonly<{ locale: Locale; messages: Messages; user: CurrentUser; branch?: string }>) {
  const copy = messages.excellence.board;
  if (!hasPermission(user.role, "excellence:view-all")) return null;
  const branches = await loadBranchOptions();
  if (!branches.ok) return <ExcellenceMessage messages={messages} title={copy.title} description={copy.loadError} />;
  const branchId = branches.options.find((option) => option.id === branch)?.id ?? null;
  return <LoadedBoard locale={locale} messages={messages} viewerId={user.id} branchId={branchId} branches={branches.options} />;
}

function ExcellenceMessage({ messages, title, description }: Readonly<{ messages: Messages; title: string; description: string }>) {
  const copy = messages.excellence.board;
  return (
    <>
      <DashboardHeader title={copy.title} description={copy.description} messages={messages} showControls={false} showHeaderImage={false} />
      <Card aria-labelledby="excellence-message-title"><div className="empty-state centered">
          <strong id="excellence-message-title">{title}</strong>
          <p>{description}</p>
        </div></Card>
    </>
  );
}

/** `branches`: the branches the Admin can choose from; absent for a Worker, who has only their own. */
async function LoadedBoard({ locale, messages, viewerId, branchId, branches }: Readonly<{ locale: Locale; messages: Messages; viewerId: string; branchId: string | null; branches?: readonly BranchOption[] }>) {
  const copy = messages.excellence.board;
  const now = Date.parse(new Date().toISOString());
  const data = await loadBranchExcellence(branchId, now, locale).catch((error: unknown) => {
    reportExcellenceError("board", error);
    return null;
  });
  if (!data) return <ExcellenceMessage messages={messages} title={copy.title} description={copy.loadError} />;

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
    />
  );
}
