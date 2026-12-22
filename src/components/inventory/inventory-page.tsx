import { DashboardHeader } from "@/components/layout/dashboard-header";
import { Card } from "@/components/layout/card";
import { InventoryWorkspace } from "@/components/inventory/inventory-workspace";
import type { CurrentUser } from "@/features/auth/session";
import { loadInventory, reportInventoryError, type InventoryData } from "@/features/inventory/server";
import { listCards } from "@/features/maintenance/server";
import { isUuid } from "@/features/wallet/model";
import type { CardChoice } from "@/features/wallet/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

/**
 * Branch inventory (المخزون, 2026-12-22). `manage`: the Maintenance Supervisor's own server-held branch
 * (`inventory:manage`); `view`: the Admin, every branch read-only (`inventory:view`), filtered by branch.
 */
export async function InventoryPage({ locale, messages, user, mode, branchFilter }: Readonly<{
  locale: Locale;
  messages: Messages;
  user: CurrentUser;
  mode: "manage" | "view";
  branchFilter: string | null;
}>) {
  const copy = messages.wallet.inventory;
  const title = mode === "manage" ? messages.navigation.supervisorPages.inventory : messages.navigation.adminPages.inventory;
  const allowed = user.permissions.includes(mode === "manage" ? "inventory:manage" : "inventory:view");
  const branchId = mode === "manage" ? user.branchId : null;
  const filter = mode === "view" && isUuid(branchFilter) ? branchFilter : null;
  let data: InventoryData | null = null;
  let cards: CardChoice[] = [];
  let failed = !allowed || (mode === "manage" && !branchId);
  if (!failed) {
    try {
      const [inventory, cardList] = await Promise.all([
        loadInventory(branchId, filter),
        mode === "manage" ? listCards(createSupabaseAdminClient(), { id: user.id, unrestricted: false }, { limit: 300 }) : Promise.resolve([]),
      ]);
      data = inventory;
      cards = cardList.filter((card) => card.closedAt === null).map((card) => ({ id: card.id, number: card.number, plate: card.plate, title: card.title }));
    } catch (error) {
      reportInventoryError("page", error);
      failed = true;
    }
  }
  if (!data) {
    const reason = !allowed ? copy.errors.forbidden : mode === "manage" && !branchId ? copy.errors.noBranch : copy.loadError;
    return (
      <>
        <DashboardHeader title={title} description={mode === "manage" ? copy.description : copy.adminDescription} messages={messages} showControls={false} showHeaderImage={false} />
        <Card as="article" span><div className="empty-state centered" role="alert"><strong>{reason}</strong></div></Card>
      </>
    );
  }
  return <InventoryWorkspace locale={locale} messages={messages} data={data} mode={mode} title={title} cards={cards} branchFilter={filter} />;
}

export function InventoryLoading({ title, messages }: Readonly<{ title: string; messages: Messages }>) {
  return (
    <>
      <DashboardHeader title={title} description={messages.wallet.inventory.adminDescription} messages={messages} showControls={false} showHeaderImage={false} />
      <Card as="article" span aria-busy="true"><div className="empty-state centered" role="status"><strong>{messages.wallet.inventory.loading}</strong></div></Card>
    </>
  );
}
