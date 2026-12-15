import "server-only";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { loadCarWashes, reportCarWashError, type CarWashesWorkspace as Data } from "@/features/car-washes/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { CarWashesWorkspace } from "./car-washes-workspace";

/**
 * Car Washes (المغسلة, 2026-12-15): the signed-in Worker's own branch only. The
 * branch is read on the server from the account (never from the request).
 */
export async function CarWashesPage({ locale, messages, userId, title }: Readonly<{ locale: Locale; messages: Messages; userId: string; title: string }>) {
  const copy = messages.carWashes;
  const data: Data | null = await loadCarWashes(userId).catch((error: unknown) => { reportCarWashError("page", error); return null; });

  if (!data || !data.hasBranch) {
    const [heading, description] = data ? [copy.noBranchTitle, copy.noBranchDescription] : [copy.loadFailedTitle, copy.loadFailedDescription];
    return (
      <>
        <DashboardHeader title={title} description={copy.description} messages={messages} showControls={false} showHeaderImage={false} />
        <section className="panel" aria-labelledby="car-washes-message-title">
          <div className="empty-state centered" role={data ? undefined : "alert"}>
            <strong id="car-washes-message-title">{heading}</strong>
            <p>{description}</p>
          </div>
        </section>
      </>
    );
  }
  return <CarWashesWorkspace locale={locale} messages={messages} data={data} title={title} />;
}
