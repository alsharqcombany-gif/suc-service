import type { ReactNode } from "react";
import { BranchDirectory } from "@/components/admin/branch-directory";
import { BranchDirectoryWorkspace } from "@/components/admin/branch-directory-workspace";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { loadBranchDirectory } from "@/features/branches/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

type Props = Readonly<{ locale: Locale; messages: Messages }>;

/** Loads the branch directory on the server (signed-in session, RLS applies) and renders it. */
export async function BranchDirectoryPage({ locale, messages }: Props) {
  const result = await loadBranchDirectory();
  if (!result.ok) {
    const copy = messages.branchDirectory;
    return (
      <BranchDirectoryStateShell messages={messages}>
        <div className="empty-state centered branch-empty-state" role="alert">
          <strong>{result.reason === "forbidden" ? copy.formErrors.forbidden : copy.loadErrorTitle}</strong>
          {result.reason === "forbidden" ? null : <p>{result.reason === "notConfigured" ? copy.notConfiguredDescription : copy.loadErrorDescription}</p>}
          {result.reason === "unavailable" ? <a className="btn secondary" href={`/${locale}/admin/branches`}>{copy.retry}</a> : null}
        </div>
      </BranchDirectoryStateShell>
    );
  }

  return (
    <BranchDirectoryWorkspace messages={messages} locale={locale} rows={result.data.rows} supervisors={result.data.supervisors} centers={result.data.centers}>
      <BranchDirectory locale={locale} messages={messages} />
    </BranchDirectoryWorkspace>
  );
}

/** Shown while the directory loads. */
export function BranchDirectoryLoading({ messages }: Readonly<{ messages: Messages }>) {
  return (
    <BranchDirectoryStateShell messages={messages}>
      <div className="empty-state centered branch-empty-state" role="status" aria-live="polite" aria-busy="true">
        <strong>{messages.branchDirectory.loadingTitle}</strong>
      </div>
    </BranchDirectoryStateShell>
  );
}

function BranchDirectoryStateShell({ messages, children }: Readonly<{ messages: Messages; children: ReactNode }>) {
  const copy = messages.branchDirectory;
  return (
    <>
      <DashboardHeader
        title={messages.navigation.adminPages.branches}
        description={copy.description}
        messages={messages}
        showControls={false}
        showHeaderImage={false}
      />
      <article className="panel span-all branch-directory-panel">
        <header className="panel-head branch-directory-head">
          <div className="panel-title">
            <h2>{copy.listTitle}</h2>
            <p>{copy.listDescription}</p>
          </div>
        </header>
        {children}
      </article>
    </>
  );
}
