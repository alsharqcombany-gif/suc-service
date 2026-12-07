import { notFound } from "next/navigation";
import { AccountProfileScreen } from "@/components/auth/onboarding-screens";
import { AppShell } from "@/components/layout/app-shell";
import { requireUser } from "@/features/auth/session";
import { getLocalizedPath, isLocale } from "@/i18n/config";
import { getMessages } from "@/i18n/dictionaries";
import { loadBranchOptions } from "@/features/branches/server";

export default async function AccountProfilePage({ params, searchParams }: { params: Promise<{ locale: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { locale: localeParam } = await params;
  const query = await searchParams;
  if (!isLocale(localeParam)) notFound();

  const user = await requireUser(localeParam, {
    returnTo: getLocalizedPath(localeParam, "account-profile"),
    allowIncompleteProfile: true,
  });
  const messages = await getMessages(localeParam);

  if (!user.profile) {
    const branchOptions = await loadBranchOptions();
    return <AccountProfileScreen locale={localeParam} messages={messages} role={user.role} profile={null} name={user.name} email={user.email} phone={user.phone} branchOptions={branchOptions.ok ? branchOptions : { ok: false }} />;
  }

  // `?edit=1` opens the edit form (with the active branch list); `?saved=1` confirms a save.
  const editing = query.edit === "1";
  const branchOptions = editing ? await loadBranchOptions() : undefined;

  return (
    <AppShell locale={localeParam} messages={messages} activeRole={user.role} activeProfile activeAdminPage={null} user={user}>
      <AccountProfileScreen
        locale={localeParam}
        messages={messages}
        role={user.role}
        profile={user.profile}
        name={user.name}
        email={user.email}
        phone={user.phone}
        editing={editing}
        saved={query.saved === "1"}
        branchOptions={branchOptions ? (branchOptions.ok ? branchOptions : { ok: false }) : undefined}
      />
    </AppShell>
  );
}
