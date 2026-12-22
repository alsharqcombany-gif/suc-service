import { DashboardHeader } from "@/components/layout/dashboard-header";
import { Suspense } from "react";
import { BranchDirectoryLoading, BranchDirectoryPage } from "@/components/admin/branch-directory-page";
import { CommunicationsLoading, CommunicationsPage } from "@/components/admin/communications-page";
import { GpsTrackingPage } from "@/components/admin/gps-tracking-page";
import { ReportsLoading, ReportsPage, type ReportsQuery } from "@/components/admin/reports-page";
import { SupportPage } from "@/components/support/support-page";
import { FollowupLoading, SavedPage } from "@/components/followup/pages";
import { VaultPage, type VaultQuery } from "@/components/admin/vault-page";
import { InventoryLoading, InventoryPage } from "@/components/inventory/inventory-page";
import type { CurrentUser } from "@/features/auth/session";
import type { Locale } from "@/i18n/config";
import type { AdminSectionKey } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { Card } from "@/components/layout/card";

type Props = Readonly<{
  title: string;
  section: AdminSectionKey;
  locale: Locale;
  messages: Messages;
  initialContactId?: string;
  /** Server-verified user (Technical Support scopes its data to it). */
  user?: CurrentUser & { role: NonNullable<CurrentUser["role"]> };
  initialTicketId?: string;
  /** Reports filters from the URL (validated on the server). */
  reportsQuery?: ReportsQuery;
  /** Vault history filters from the URL (validated on the server). */
  vaultQuery?: VaultQuery;
  /** Inventory branch filter from the URL (validated on the server). */
  inventoryBranch?: string;
}>;

export function AdminSectionPage({ title, section, locale, messages, initialContactId, user, initialTicketId, reportsQuery, vaultQuery, inventoryBranch }: Props) {
  const isBranchesPage = section === "branches";

  if (isBranchesPage) {
    return (
      <Suspense fallback={<BranchDirectoryLoading messages={messages} />}>
        <BranchDirectoryPage locale={locale} messages={messages} />
      </Suspense>
    );
  }

  if (section === "reports") {
    return (
      <Suspense key={JSON.stringify(reportsQuery ?? {})} fallback={<ReportsLoading messages={messages} />}>
        <ReportsPage locale={locale} messages={messages} query={reportsQuery ?? {}} />
      </Suspense>
    );
  }

  if (section === "vault") {
    return (
      <Suspense key={JSON.stringify(vaultQuery ?? {})} fallback={<VaultLoading title={title} messages={messages} />}>
        <VaultPage locale={locale} messages={messages} query={vaultQuery ?? {}} />
      </Suspense>
    );
  }

  // Branch inventory, every branch read-only (2026-12-22).
  if (section === "inventory" && user) {
    return (
      <Suspense key={inventoryBranch ?? ""} fallback={<InventoryLoading title={title} messages={messages} />}>
        <InventoryPage locale={locale} messages={messages} user={user} mode="view" branchFilter={inventoryBranch ?? null} />
      </Suspense>
    );
  }

  if (section === "trips") return <GpsTrackingPage locale={locale} messages={messages} />;
  if (section === "communications") {
    return (
      <Suspense fallback={<CommunicationsLoading locale={locale} messages={messages} />}>
        <CommunicationsPage locale={locale} messages={messages} initialContactId={initialContactId} />
      </Suspense>
    );
  }

  // Saved (2026-12-13): vehicles the Admin bookmarked on the branch vehicle profile.
  if (section === "saved" && user) {
    return (
      <Suspense fallback={<FollowupLoading messages={messages} />}>
        <SavedPage locale={locale} messages={messages} user={user} variant="admin" />
      </Suspense>
    );
  }
  if (section === "support" && user) {
    return <SupportPage locale={locale} messages={messages} user={user} title={title} initialTicketId={initialTicketId} />;
  }

  return (
    <>
      <DashboardHeader title={title} description={messages.dashboard.noDataDescription} messages={messages} showControls={false} showHeaderImage={false} />
      <Card as="article" span><div className="empty-state centered">
          <strong>{messages.dashboard.noDataTitle}</strong>
          <p>{messages.dashboard.noDataDescription}</p>
        </div></Card>
    </>
  );
}

function VaultLoading({ title, messages }: Readonly<{ title: string; messages: Messages }>) {
  return (
    <>
      <DashboardHeader title={title} description={messages.vault.description} messages={messages} showControls={false} showHeaderImage={false} />
      <Card as="article" span aria-busy="true"><div className="empty-state centered" role="status"><strong>{messages.vault.loading}</strong></div></Card>
    </>
  );
}
