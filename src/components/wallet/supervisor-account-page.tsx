import { DashboardHeader } from "@/components/layout/dashboard-header";
import { Card } from "@/components/layout/card";
import { SupervisorAccountWorkspace } from "@/components/wallet/supervisor-account-workspace";
import type { CurrentUser } from "@/features/auth/session";
import { loadInventory, reportInventoryError } from "@/features/inventory/server";
import type { InventoryItem } from "@/features/inventory/model";
import { loadOwnAccount, reportWalletError, type OwnAccountData } from "@/features/wallet/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { TranslatedContent } from "@/components/i18n/translated-content";

/**
 * My bank account (حسابي البنكي, Maintenance Supervisor, 2026-12-22). The page authorized
 * `dashboard:supervisor`; reading one's own account needs `wallet:own`, checked here on the server.
 */
export async function SupervisorAccountPage({ locale, messages, user, highlight }: Readonly<{ locale: Locale; messages: Messages; user: CurrentUser; highlight: string | null }>) {
  const title = messages.navigation.supervisorPages["bank-account"];
  const allowed = user.permissions.includes("wallet:own");
  let data: OwnAccountData | null = null;
  let items: InventoryItem[] = [];
  if (allowed) {
    const [account, inventory] = await Promise.all([
      loadOwnAccount(user.id).catch((error: unknown) => { reportWalletError("page", error); return null; }),
      user.branchId ? loadInventory(user.branchId).catch((error: unknown) => { reportInventoryError("accountPage", error); return null; }) : Promise.resolve(null),
    ]);
    data = account;
    items = inventory?.items ?? [];
  }
  if (!data) {
    return (
      <TranslatedContent locale={locale}>
        <>
          <DashboardHeader title={title} description={messages.wallet.overview} messages={messages} showControls={false} showHeaderImage={false} />
          <Card as="article" span><div className="empty-state centered" role="alert"><strong>{allowed ? messages.wallet.loadError : messages.wallet.errors.forbidden}</strong></div></Card>
        </>
      </TranslatedContent>
    );
  }
  return <TranslatedContent locale={locale}><SupervisorAccountWorkspace locale={locale} messages={messages} data={data} items={items} highlight={highlight} /></TranslatedContent>;
}
