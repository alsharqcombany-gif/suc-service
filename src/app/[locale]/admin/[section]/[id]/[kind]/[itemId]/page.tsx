import { notFound } from "next/navigation";
import { Suspense } from "react";
import { BranchPersonPage, BranchVehiclePage } from "@/components/admin/branch-profiles";
import { AppShell } from "@/components/layout/app-shell";
import { hasPermission } from "@/features/auth/permissions";
import { requireUser } from "@/features/auth/session";
import { isUuid } from "@/features/tracking/model";
import { getMessages } from "@/i18n/dictionaries";
import { isLocale } from "@/i18n/config";

/**
 * Profiles opened from the Admin branch page:
 * /[locale]/admin/branches/[branchId]/team/[userId] and …/vehicles/[vehicleId]
 * (`branches:manage`; the loaders check it again and that the record belongs to the branch).
 */
export default async function AdminBranchProfileRoute({ params }: { params: Promise<{ locale: string; section: string; id: string; kind: string; itemId: string }> }) {
  const { locale: localeParam, section, id, kind, itemId } = await params;
  if (!isLocale(localeParam) || section !== "branches" || (kind !== "team" && kind !== "vehicles") || !isUuid(id) || !isUuid(itemId)) notFound();

  const user = await requireUser(localeParam, { permission: "dashboard:admin", returnTo: `/branches/${id}/${kind}/${itemId}` });
  if (!hasPermission(user.role, "branches:manage")) notFound();
  const messages = await getMessages(localeParam);
  const base = { locale: localeParam, messages, branchId: id };
  const loading = (
    <article className="panel span-all">
      <div className="empty-state centered" role="status" aria-busy="true"><strong>{messages.branchDirectory.detailLoading}</strong></div>
    </article>
  );

  return (
    <AppShell locale={localeParam} messages={messages} activeRole="admin" activeAdminPage="branches" user={user}>
      <Suspense fallback={loading}>
        {kind === "team"
          ? <BranchPersonPage {...base} userId={itemId} />
          : <BranchVehiclePage {...base} vehicleId={itemId} canMessage={hasPermission(user.role, "communications:manage")} canSave={hasPermission(user.role, "saved:use")} />}
      </Suspense>
    </AppShell>
  );
}
