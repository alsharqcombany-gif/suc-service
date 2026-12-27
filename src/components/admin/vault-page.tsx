import Link from "next/link";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { VaultWorkspace } from "@/components/admin/vault-workspace";
import { AccountsReviewWorkspace } from "@/components/wallet/accounts-review-workspace";
import { parseMonthParam } from "@/components/wallet/format";
import { authorize } from "@/features/auth/session";
import { hasPermission } from "@/features/auth/permissions";
import { parseKindFilter, parseMonthFilter, riyadhToday } from "@/features/vault/model";
import { loadVaultPage, reportVaultError, type VaultPageData } from "@/features/vault/server";
import { isUuid } from "@/features/wallet/model";
import { loadAccountsReview, reportWalletError, type AccountsReviewData } from "@/features/wallet/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { Card } from "@/components/layout/card";
import { TranslatedContent } from "@/components/i18n/translated-content";

export type VaultQuery = Readonly<{ kind?: string; month?: string; tab?: string; entry?: string; supervisor?: string }>;

/**
 * Vault (الخزنة): loaded on the server after `vault:manage` (Admin,
 * Developer). Filters (kind, month) live in the URL; recording and reversing
 * go through server actions that authorize again. Second tab (2026-12-22):
 * the Maintenance Supervisors' bank accounts (`wallet:review`).
 */
export async function VaultPage({ locale, messages, query }: Readonly<{ locale: Locale; messages: Messages; query: VaultQuery }>) {
  const copy = messages.vault;
  const title = messages.navigation.adminPages.vault;

  if (query.tab === "accounts") return <TranslatedContent locale={locale}><AccountsTab locale={locale} messages={messages} query={query} /></TranslatedContent>;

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
  const tabs = auth.ok && hasPermission(auth.user.role, "wallet:review") ? <VaultTabs messages={messages} active="vault" /> : null;

  if (!data) {
    return (
      <TranslatedContent locale={locale}>
        <>
          <DashboardHeader title={title} description={copy.description} messages={messages} showControls={false} showHeaderImage={false} />
          {tabs}
          <Card as="article" span><div className="empty-state centered" role="alert"><strong>{auth.ok ? copy.loadError : copy.errors.forbidden}</strong></div></Card>
        </>
      </TranslatedContent>
    );
  }

  return <TranslatedContent locale={locale}><VaultWorkspace locale={locale} messages={messages} data={data} filters={{ kind, month }} today={riyadhToday()} tabs={tabs} /></TranslatedContent>;
}

async function AccountsTab({ locale, messages, query }: Readonly<{ locale: Locale; messages: Messages; query: VaultQuery }>) {
  const title = messages.navigation.adminPages.vault;
  const month = parseMonthParam(query.month);
  const supervisor = isUuid(query.supervisor) ? query.supervisor : null;
  const auth = await authorize("wallet:review", { readOnly: true });
  let data: AccountsReviewData | null = null;
  if (auth.ok) {
    try {
      data = await loadAccountsReview(month ?? new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 7), { userId: supervisor, month });
    } catch (error) {
      reportWalletError("review", error);
    }
  }
  const tabs = <VaultTabs messages={messages} active="accounts" />;
  if (!data) {
    return (
      <>
        <DashboardHeader title={title} description={messages.wallet.review.description} messages={messages} showControls={false} showHeaderImage={false} />
        {tabs}
        <Card as="article" span><div className="empty-state centered" role="alert"><strong>{auth.ok ? messages.wallet.loadError : messages.wallet.errors.forbidden}</strong></div></Card>
      </>
    );
  }
  return <AccountsReviewWorkspace locale={locale} messages={messages} data={data} tabs={tabs} highlight={isUuid(query.entry) ? query.entry : null} />;
}

/** The Vault's two sections as links (each its own URL). */
function VaultTabs({ messages, active }: Readonly<{ messages: Messages; active: "vault" | "accounts" }>) {
  const copy = messages.wallet.review;
  return (
    <nav className="reports-tabs span-all" aria-label={copy.tabsLabel}>
      <Link href="/vault" className={active === "vault" ? "is-active" : undefined} aria-current={active === "vault" ? "page" : undefined}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="12" cy="12" r="3.5" /></svg>
        {copy.vaultTab}
      </Link>
      <Link href="/vault?tab=accounts" className={active === "accounts" ? "is-active" : undefined} aria-current={active === "accounts" ? "page" : undefined}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 10 12 4l9 6M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 20h18" /></svg>
        {copy.accountsTab}
      </Link>
    </nav>
  );
}
