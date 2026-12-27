import { notFound } from "next/navigation";
import { Suspense } from "react";
import { BranchPersonPage, BranchVehiclePage } from "@/components/admin/branch-profiles";
import { AppShell } from "@/components/layout/page-shell";
import { hasPermission } from "@/features/auth/permissions";
import { requireUser } from "@/features/auth/session";
import { isUuid } from "@/features/tracking/model";
import { getMessages } from "@/i18n/dictionaries";
import { isLocale } from "@/i18n/config";
import { Card } from "@/components/layout/card";
import { TranslatedContent } from "@/components/i18n/translated-content";

/**
 * Profiles opened from the Admin branch page:
 * /[locale]/admin/branches/[branchId]/team/[userId] and …/vehicles/[vehicleId]
 * (`branches:manage`; the loaders check it again and that the record belongs to the branch).
 */
export default async function AdminBranchProfileRoute({ params }: { params: Promise<{ locale: string; section: string; id: string; kind: string; itemId: string }> }) {
  const { locale: localeParam, section, id, kind, itemId } = await params;
  if (!isLocale(localeParam) || section !== "branches" || (kind !== "team" && kind !== "vehicles") || !isUuid(id) || !isUuid(itemId)) notFound();

  const user = await requireUser(localeParam, { permission: "branches:manage", returnTo: `/branches/${id}/${kind}/${itemId}` });
  const messages = await getMessages(localeParam);
  const base = { locale: localeParam, messages, branchId: id };
  const loading = (
    <Card as="article" span><div className="empty-state centered" role="status" aria-busy="true"><strong>{messages.branchDirectory.detailLoading}</strong></div></Card>
  );

  return (
    <AppShell locale={localeParam} messages={messages} activeRole="admin" activeAdminPage="branches" user={user}>
      <TranslatedContent locale={localeParam}>
        <Suspense fallback={loading}>
          {kind === "team"
            ? <BranchPersonPage {...base} userId={itemId} manager={hasPermission(user.role, "accounts:manage") && !user.viewedBy ? { viewerId: user.id } : null} />
            : <BranchVehiclePage {...base} vehicleId={itemId} canSave={hasPermission(user.role, "saved:use")} />}
        </Suspense>
      </TranslatedContent>
    </AppShell>
  );
}
