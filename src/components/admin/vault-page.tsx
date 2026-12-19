import { DashboardHeader } from "@/components/layout/dashboard-header";
import { VaultWorkspace } from "@/components/admin/vault-workspace";
import { authorize } from "@/features/auth/session";
import { parseKindFilter, parseMonthFilter, riyadhToday } from "@/features/vault/model";
import { loadVaultPage, reportVaultError, type VaultPageData } from "@/features/vault/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { Card } from "@/components/layout/card";

export type VaultQuery = Readonly<{ kind?: string; month?: string }>;

/**
 * Vault (الخزنة): loaded on the server after `vault:manage` (Admin,
 * Developer). Filters (kind, month) live in the URL; recording and reversing
 * go through server actions that authorize again.
 */
export async function VaultPage({ locale, messages, query }: Readonly<{ locale: Locale; messages: Messages; query: VaultQuery }>) {
  const copy = messages.vault;
  const title = messages.navigation.adminPages.vault;
  const kind = parseKindFilter(query.kind);
  const month = parseMonthFilter(query.month);

  const auth = await authorize("vault:manage", { readOnly: true });
  let data: VaultPageData | null = null;
  if (auth.ok) {
    try {
      data = await loadVaultPage({ kind, month });
    } catch (error) {
      reportVaultError("load", error);
    }
  }

  if (!data) {
    return (
      <>
        <DashboardHeader title={title} description={copy.description} messages={messages} showControls={false} showHeaderImage={false} />
        <Card as="article" span><div className="empty-state centered" role="alert"><strong>{auth.ok ? copy.loadError : copy.errors.forbidden}</strong></div></Card>
      </>
    );
  }

  return <VaultWorkspace locale={locale} messages={messages} data={data} filters={{ kind, month }} today={riyadhToday()} />;
}
