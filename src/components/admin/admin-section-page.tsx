import { DashboardHeader } from "@/components/layout/dashboard-header";
import { BranchDirectory } from "@/components/admin/branch-directory";
import { BranchDirectoryWorkspace } from "@/components/admin/branch-directory-workspace";
import { CommunicationsWorkspace } from "@/components/admin/communications-workspace";
import { GpsTrackingWorkspace } from "@/components/admin/gps-tracking-workspace";
import type { Locale } from "@/i18n/config";
import type { AdminSectionKey } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

type Props = Readonly<{ title: string; section: AdminSectionKey; locale: Locale; messages: Messages }>;

export function AdminSectionPage({ title, section, locale, messages }: Props) {
  const isBranchesPage = section === "branches";

  if (isBranchesPage) {
    return (
      <BranchDirectoryWorkspace messages={messages} locale={locale}>
        <BranchDirectory locale={locale} messages={messages} />
      </BranchDirectoryWorkspace>
    );
  }

  if (section === "trips") return <GpsTrackingWorkspace messages={messages} />;
  if (section === "communications") return <CommunicationsWorkspace messages={messages} />;

  return (
    <>
      <DashboardHeader title={title} description={messages.dashboard.noDataDescription} messages={messages} showControls={false} showHeaderImage={false} />
      <article className="panel span-all">
        <div className="empty-state centered">
          <strong>{messages.dashboard.noDataTitle}</strong>
          <p>{messages.dashboard.noDataDescription}</p>
        </div>
      </article>
    </>
  );
}
