import "server-only";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { SAUDI_TIME_ZONE } from "@/components/fleet/format";
import type { CurrentUser } from "@/features/auth/session";
import { loadBranchExcellence, reportExcellenceError } from "@/features/excellence/server";
import type { Locale } from "@/i18n/config";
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
  const now = Date.parse(new Date().toISOString());

  const message = (title: string, description: string) => (
    <>
      <DashboardHeader title={copy.title} description={copy.description} messages={messages} showControls={false} showHeaderImage={false} />
      <Card aria-labelledby="excellence-message-title"><div className="empty-state centered">
          <strong id="excellence-message-title">{title}</strong>
          <p>{description}</p>
        </div></Card>
    </>
  );

  if (!user.branchId) return message(copy.noBranchTitle, copy.noBranchDescription);

  const data = await loadBranchExcellence(user.branchId, now, locale).catch((error: unknown) => {
    reportExcellenceError("board", error);
    return null;
  });
  if (!data) return message(copy.title, copy.loadError);

  const monthLabel = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: SAUDI_TIME_ZONE }).format(now);
  const dayLabel = new Intl.DateTimeFormat(locale, { weekday: "long", day: "numeric", month: "long", timeZone: SAUDI_TIME_ZONE }).format(now);

  return (
    <ExcellenceBoard
      locale={locale}
      messages={messages}
      branchId={user.branchId}
      branchName={data.branchName}
      viewerId={user.id}
      board={data.board}
      updatedAt={data.updatedAt}
      monthLabel={monthLabel}
      dayLabel={dayLabel}
    />
  );
}
