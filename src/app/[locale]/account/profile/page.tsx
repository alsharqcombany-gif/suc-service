import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { AccountProfileScreen } from "@/components/auth/onboarding-screens";
import { AppShell } from "@/components/layout/page-shell";
import { TourOpening } from "@/components/tour/tour-opening";
import { TourSession } from "@/components/tour/tour-session";
import { requireUser } from "@/features/auth/session";
import type { ShiftOptionsResult } from "@/components/auth/account-profile-form";
import { WorkShiftsCard } from "@/components/availability/work-shifts-card";
import { pickedChoice, shiftChoices, shiftOption, type PickedShift } from "@/features/availability/model";
import { listWorkShifts, loadAvailability, loadPersonShift, reportAvailabilityError } from "@/features/availability/server";
import { tourIsDue } from "@/features/tour/model";
import { TOUR_STARTED_COOKIE, isTourRole } from "@/features/tour/steps";
import { getContentText } from "@/features/translation/server";
import { getLocalizedPath, isLocale, type Locale } from "@/i18n/config";
import { getMessages } from "@/i18n/dictionaries";
import { loadTourMessages } from "@/i18n/messages/tour";
import { loadBranchOptions } from "@/features/branches/server";
import { hasPermission } from "@/features/auth/permissions";
import { TranslatedContent } from "@/components/i18n/translated-content";

/** The shifts the profile form offers, each with its hours, once per period to choose; `picked`: the one the person is on. */
async function shiftOptionsFor(locale: Locale, picked: PickedShift | null): Promise<ShiftOptionsResult> {
  try {
    const shifts = await listWorkShifts();
    const tx = await getContentText(locale, shifts);
    return { ok: true, current: (picked && pickedChoice(picked)?.id) ?? null, options: shifts.flatMap(shiftChoices).map((choice) => shiftOption(choice, locale, tx)) };
  } catch (error) {
    reportAvailabilityError("profileOptions", error);
    return { ok: false };
  }
}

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
    const canManageShifts = user.role === "admin" && hasPermission(user.role, "branches:manage");
    const hasTour = !user.viewedBy && isTourRole(user.role) && tourIsDue(user.tour, false);
    const [branchOptions, shiftOptions, workShifts, tourWords, cookieStore] = await Promise.all([
      loadBranchOptions(),
      shiftOptionsFor(localeParam, null),
      canManageShifts ? listWorkShifts().catch((error: unknown) => { reportAvailabilityError("adminShifts", error); return null; }) : Promise.resolve(undefined),
      hasTour ? loadTourMessages(localeParam) : undefined,
      cookies(),
    ]);
    return (
      <>
        <TourSession user={user} hasProfile={false} locale={localeParam} messages={messages} words={tourWords} />
        {tourWords ? <TourOpening name={user.name} words={tourWords} messages={messages} resumed={cookieStore.get(TOUR_STARTED_COOKIE)?.value === user.id} /> : null}
        <AccountProfileScreen locale={localeParam} messages={messages} role={user.role} accountId={user.id} profile={null} name={user.name} email={user.email} phone={user.phone} avatarUrl={user.avatarUrl} branchOptions={branchOptions.ok ? branchOptions : { ok: false }} shiftOptions={shiftOptions}
      shiftManagement={workShifts !== undefined ? <WorkShiftsCard locale={localeParam} messages={messages} shifts={workShifts} /> : undefined} />
      </>
    );
  }

  // `?edit=1` opens the edit form (with the active branch list); each detail is saved as it changes; `?saved=1` confirms it afterwards.
  const editing = query.edit === "1";
  // Workers and Drivers see their own status here only, as a dot on their picture (user request 2026-12-22).
  const hasPresence = user.role === "worker" || user.role === "driver";
  const [pickedShift, presence] = await Promise.all([
    loadPersonShift(user.id).catch((error: unknown) => { reportAvailabilityError("profileShift", error); return null; }),
    hasPresence ? loadAvailability([user.id]).then((all) => all.get(user.id) ?? null, (error: unknown) => { reportAvailabilityError("profilePresence", error); return null; }) : Promise.resolve(null),
  ]);
  const shiftChoice = pickedShift && pickedChoice(pickedShift);
  const tx = await getContentText(localeParam, pickedShift);
  const [branchOptions, shiftOptions] = editing ? await Promise.all([loadBranchOptions(), shiftOptionsFor(localeParam, pickedShift)]) : [];
  // Every role except Admin keeps its branch once set (user decision 2026-12-09); the server enforces it.
  const branchLocked = user.role !== "admin" && Boolean(user.branchId ?? user.profile.branchId);

  return (
    <AppShell locale={localeParam} messages={messages} activeRole={user.role} activeProfile activeAdminPage={null} user={user}>
      <TranslatedContent locale={localeParam}>
        <AccountProfileScreen
          locale={localeParam}
          messages={messages}
          role={user.role}
          profile={user.profile}
          name={user.name}
          email={user.email}
          phone={user.phone}
          avatarUrl={user.avatarUrl}
          editing={editing}
          saved={query.saved === "1"}
          branchLocked={branchLocked}
          branchOptions={branchOptions ? (branchOptions.ok ? branchOptions : { ok: false }) : undefined}
          shiftOptions={shiftOptions}
          shiftName={shiftChoice?.period ? shiftOption(shiftChoice, localeParam, tx).label : tx(pickedShift?.shift.names[localeParam] ?? null)}
          periodMissing={pickedShift !== null && !shiftChoice}
          presence={presence}
        />
      </TranslatedContent>
    </AppShell>
  );
}
