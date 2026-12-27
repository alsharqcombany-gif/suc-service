import { DashboardHeader } from "@/components/layout/dashboard-header";
import { Card } from "@/components/layout/card";
import { InventoryWorkspace } from "@/components/inventory/inventory-workspace";
import type { CurrentUser } from "@/features/auth/session";
import { loadInventory, reportInventoryError, type InventoryData } from "@/features/inventory/server";
import { listCards } from "@/features/maintenance/server";
import type { CardChoice } from "@/features/wallet/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { TranslatedContent } from "@/components/i18n/translated-content";

/**
 * Branch inventory (المخزون, 2026-12-22): the Maintenance Supervisor's own server-held branch
 * (`inventory:manage`). Reserved for the Maintenance Supervisor; the Admin has no access (2026-12-23).
 */
export async function InventoryPage({ locale, messages, user }: Readonly<{
  locale: Locale;
  messages: Messages;
  user: CurrentUser;
}>) {
  const copy = messages.wallet.inventory;
  const title = messages.navigation.supervisorPages.inventory;
  const allowed = user.permissions.includes("inventory:manage");
  const branchId = user.branchId;
  let data: InventoryData | null = null;
  let cards: CardChoice[] = [];
  if (allowed && branchId) {
    try {
      const [inventory, cardList] = await Promise.all([
        loadInventory(branchId),
        listCards(createSupabaseAdminClient(), { id: user.id, unrestricted: false }, { limit: 300 }),
      ]);
      data = inventory;
      cards = cardList.filter((card) => card.closedAt === null).map((card) => ({ id: card.id, number: card.number, plate: card.plate, title: card.title }));
    } catch (error) {
      reportInventoryError("page", error);
    }
  }
  if (!data) {
    const reason = !allowed ? copy.errors.forbidden : !branchId ? copy.errors.noBranch : copy.loadError;
    return (
      <TranslatedContent locale={locale}>
        <>
          <DashboardHeader title={title} description={copy.description} messages={messages} showControls={false} showHeaderImage={false} />
          <Card as="article" span><div className="empty-state centered" role="alert"><strong>{reason}</strong></div></Card>
        </>
      </TranslatedContent>
    );
  }
  return <TranslatedContent locale={locale}><InventoryWorkspace locale={locale} messages={messages} data={data} title={title} cards={cards} /></TranslatedContent>;
}

export function InventoryLoading({ title, messages }: Readonly<{ title: string; messages: Messages }>) {
  return (
    <>
      <DashboardHeader title={title} description={messages.wallet.inventory.description} messages={messages} showControls={false} showHeaderImage={false} />
      <Card as="article" span aria-busy="true"><div className="empty-state centered" role="status"><strong>{messages.wallet.inventory.loading}</strong></div></Card>
    </>
  );
}
