import { notFound } from "next/navigation";
import { AccountProfileScreen } from "@/components/auth/onboarding-screens";
import { AppShell } from "@/components/layout/app-shell";
import { requireUser } from "@/features/auth/session";
import type { ShiftOptionsResult } from "@/components/auth/account-profile-form";
import { WorkShiftsCard } from "@/components/availability/work-shifts-card";
import { shiftHours } from "@/features/availability/model";
import { listWorkShifts, loadAvailability, loadPersonShift, reportAvailabilityError } from "@/features/availability/server";
import { getLocalizedPath, isLocale, type Locale } from "@/i18n/config";
import { getMessages } from "@/i18n/dictionaries";
import { loadBranchOptions } from "@/features/branches/server";
import { hasPermission } from "@/features/auth/permissions";
import { listTaskTypeCards, reportExcellenceError } from "@/features/excellence/server";
import { TaskEvaluationAdmin } from "@/components/excellence/task-evaluation-admin";
import { listEvaluations, listEvaluationWorkerChoices, loadStarValues } from "@/features/excellence/evaluation-server";
import { listBranchChoices, reportWorkError } from "@/features/work/server";
import { FaultCategoryCards } from "@/components/maintenance/fault-category-cards";
import { FaultReportCategoryCards } from "@/components/maintenance/fault-report-category-cards";
import { listFaultReportCategories, reportFaultError } from "@/features/faults/server";
import { listFaultCategories, reportFaultTypeError } from "@/features/maintenance/fault-types-server";
import { AppealThresholdsCard } from "@/components/admin/appeal-thresholds-card";
import { loadAppealRules, reportAppealError } from "@/features/appeals/server";

type ShiftChoice = Awaited<ReturnType<typeof loadPersonShift>>;

/** The shifts the profile form offers, each with its hours; `current`: the one the person is on. */
async function shiftOptionsFor(locale: Locale, current: ShiftChoice): Promise<ShiftOptionsResult> {
  try {
    const shifts = await listWorkShifts();
    return { ok: true, current: current?.id ?? null, options: shifts.map((shift) => ({ id: shift.id, label: `${shift.names[locale]} · ${shiftHours(shift.schedule)}` })) };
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
    const [branchOptions, shiftOptions, workShifts] = await Promise.all([
      loadBranchOptions(),
      shiftOptionsFor(localeParam, null),
      canManageShifts ? listWorkShifts().catch((error: unknown) => { reportAvailabilityError("adminShifts", error); return null; }) : Promise.resolve(undefined),
    ]);
    return <AccountProfileScreen locale={localeParam} messages={messages} role={user.role} profile={null} name={user.name} email={user.email} phone={user.phone} branchOptions={branchOptions.ok ? branchOptions : { ok: false }} shiftOptions={shiftOptions}
      shiftManagement={workShifts !== undefined ? <WorkShiftsCard locale={localeParam} messages={messages} shifts={workShifts} /> : undefined} />;
  }

  // `?edit=1` opens the edit form (with the active branch list); `?saved=1` confirms a save.
  const editing = query.edit === "1";
  // Workers and Drivers see their own status here only, as a dot on their picture (user request 2026-12-22).
  const hasPresence = user.role === "worker" || user.role === "driver";
  const [pickedShift, presence] = await Promise.all([
    loadPersonShift(user.id).catch((error: unknown) => { reportAvailabilityError("profileShift", error); return null; }),
    hasPresence ? loadAvailability([user.id]).then((all) => all.get(user.id) ?? null, (error: unknown) => { reportAvailabilityError("profilePresence", error); return null; }) : Promise.resolve(null),
  ]);
  const [branchOptions, shiftOptions] = editing ? await Promise.all([loadBranchOptions(), shiftOptionsFor(localeParam, pickedShift)]) : [];
  // Every role except Admin keeps its branch once set (user decision 2026-12-09); the server enforces it.
  const branchLocked = user.role !== "admin" && Boolean(user.branchId ?? user.profile.branchId);
  // Admin profile → Tasks and Evaluations: every task type, its 1–5 rating, and whether Workers can choose it.
  // Each type also has an allotted time and a branch, chosen from every branch (2026-12-12).
  const canManageEvaluations = user.role === "admin" && hasPermission(user.role, "evaluations:manage");
  // Admin profile → Evaluation (2026-12-17), above it: branch evaluations and the stars of each task type.
  const [evaluations, typeBranches, branchEvaluations, starValues, evaluationWorkers] = canManageEvaluations
    ? await Promise.all([
      listTaskTypeCards().catch((error: unknown) => { reportExcellenceError("types", error); return null; }),
      listBranchChoices().catch((error: unknown) => { reportWorkError("branches", error); return null; }),
      listEvaluations().catch((error: unknown) => { reportExcellenceError("evaluations", error); return null; }),
      loadStarValues().catch((error: unknown) => { reportExcellenceError("stars", error); return null; }),
      // Workers an evaluation can cover by name (user request 2026-12-19).
      listEvaluationWorkerChoices(localeParam).catch((error: unknown) => { reportExcellenceError("evaluationWorkers", error); return null; }),
    ])
    : [undefined, null, null, null, null];
  // Admin profile → Fault categories (2026-12-13): days per category for a new card's expected completion date.
  const canManageFaultTypes = user.role === "admin" && hasPermission(user.role, "fault-types:manage");
  const faultCategories = canManageFaultTypes
    ? await listFaultCategories().catch((error: unknown) => { reportFaultTypeError("profile", error); return null; })
    : undefined;
  // Admin profile → Fault report categories (2026-12-22): what Workers pick under "Fault detected", and the alert level.
  const faultReportCategories = canManageFaultTypes
    ? await listFaultReportCategories(localeParam).catch((error: unknown) => { reportFaultError("profile", error); return null; })
    : undefined;
  // Admin profile → Shift schedules (2026-12-20): the shifts every employee picks from in their own profile.
  const canManageShifts = user.role === "admin" && hasPermission(user.role, "branches:manage");
  const workShifts = canManageShifts
    ? await listWorkShifts().catch((error: unknown) => { reportAvailabilityError("adminShifts", error); return null; })
    : undefined;

  // Admin profile → Appeal thresholds (2026-12-22): when an approved task may be appealed.
  const canDecideAppeals = user.role === "admin" && hasPermission(user.role, "appeals:decide");
  const appealRules = canDecideAppeals
    ? await loadAppealRules().catch((error: unknown) => { reportAppealError("profile", error); return null; })
    : undefined;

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
        avatarUrl={user.avatarUrl}
        editing={editing}
        saved={query.saved === "1"}
        branchLocked={branchLocked}
        evaluations={evaluations !== undefined || faultCategories !== undefined || workShifts !== undefined || appealRules !== undefined ? (
          <>
            {workShifts !== undefined ? <WorkShiftsCard locale={localeParam} messages={messages} shifts={workShifts} /> : null}
            {faultCategories !== undefined ? <FaultCategoryCards locale={localeParam} messages={messages} categories={faultCategories} /> : null}
            {faultReportCategories !== undefined ? <FaultReportCategoryCards locale={localeParam} messages={messages} categories={faultReportCategories} /> : null}
            {evaluations !== undefined ? <TaskEvaluationAdmin locale={localeParam} messages={messages} types={evaluations} branches={typeBranches} evaluations={branchEvaluations} stars={starValues} workers={evaluationWorkers} /> : null}
            {appealRules !== undefined ? <AppealThresholdsCard locale={localeParam} messages={messages} rules={appealRules} /> : null}
          </>
        ) : undefined}
        branchOptions={branchOptions ? (branchOptions.ok ? branchOptions : { ok: false }) : undefined}
        shiftOptions={shiftOptions}
        shiftName={pickedShift?.names[localeParam] ?? null}
        presence={presence}
      />
    </AppShell>
  );
}
