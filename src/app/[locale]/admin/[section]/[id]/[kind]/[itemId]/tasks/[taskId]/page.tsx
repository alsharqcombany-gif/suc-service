import { notFound } from "next/navigation";
import { Suspense } from "react";
import { BranchPersonTaskPage } from "@/components/admin/branch-profiles";
import { Card } from "@/components/layout/card";
import { AppShell } from "@/components/layout/page-shell";
import { requireUser } from "@/features/auth/session";
import { isUuid } from "@/features/tracking/model";
import { isLocale } from "@/i18n/config";
import { getMessages } from "@/i18n/dictionaries";

/**
 * One recorded task of a branch team member, opened from their profile (user request 2026-12-27):
 * /[locale]/admin/branches/[branchId]/team/[userId]/tasks/[taskId]. Read-only (`branches:manage`; the loader
 * checks it again, that the person is on the branch's team and that the task is theirs).
 */
export default async function AdminBranchPersonTaskRoute({ params }: { params: Promise<{ locale: string; section: string; id: string; kind: string; itemId: string; taskId: string }> }) {
  const { locale, section, id, kind, itemId, taskId } = await params;
  if (!isLocale(locale) || section !== "branches" || kind !== "team" || ![id, itemId, taskId].every(isUuid)) notFound();

  const user = await requireUser(locale, { permission: "branches:manage", returnTo: `/branches/${id}/team/${itemId}/tasks/${taskId}` });
  const messages = await getMessages(locale);
  return (
    <AppShell locale={locale} messages={messages} activeRole="admin" activeAdminPage="branches" user={user}>
      <Suspense fallback={<Card as="article" span><div className="empty-state centered" role="status" aria-busy="true"><strong>{messages.branchDirectory.detailLoading}</strong></div></Card>}>
        <BranchPersonTaskPage locale={locale} messages={messages} branchId={id} userId={itemId} taskId={taskId} />
      </Suspense>
    </AppShell>
  );
}
