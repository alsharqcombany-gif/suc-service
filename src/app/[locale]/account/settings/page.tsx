import { notFound, redirect } from "next/navigation";
import { WorkShiftsCard } from "@/components/availability/work-shifts-card";
import { TaskEvaluationAdmin } from "@/components/excellence/task-evaluation-admin";
import { AppShell } from "@/components/layout/page-shell";
import { FaultManagementAdmin } from "@/components/maintenance/fault-management-admin";
import { hasPermission } from "@/features/auth/permissions";
import { requireUser } from "@/features/auth/session";
import { listWorkShifts, reportAvailabilityError } from "@/features/availability/server";
import { listEvaluations, listEvaluationWorkerChoices, loadStarValues } from "@/features/excellence/evaluation-server";
import { listTaskTypeCards, reportExcellenceError } from "@/features/excellence/server";
import { listFaultReportCategories, reportFaultError } from "@/features/faults/server";
import { listFaultCategories, reportFaultTypeError } from "@/features/maintenance/fault-types-server";
import { loadServiceSettings, reportServiceError } from "@/features/vehicle-service/server";
import { listBranchChoices, reportWorkError } from "@/features/work/server";
import { getLocalizedPath, isLocale } from "@/i18n/config";
import { getMessages } from "@/i18n/dictionaries";
import { TranslatedContent } from "@/components/i18n/translated-content";

/**
 * Admin → Settings (user request 2026-12-23): the system options that used to follow the personal
 * details on the Admin Settings. Personal details stay on `/account/profile`. Admin only; each card
 * also needs its own permission, and every change is authorized again by its action.
 */
export default async function AccountSettingsPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();

  const user = await requireUser(locale, { returnTo: getLocalizedPath(locale, "account-settings") });
  if (user.role !== "admin") redirect(getLocalizedPath(locale, "dashboard"));
  const messages = await getMessages(locale);

  /** Loads a card's data: undefined = not permitted (no card); null = could not be loaded (the card says so). */
  const load = <T,>(allowed: boolean, read: () => Promise<T>, report: (error: unknown) => void): Promise<T | null | undefined> =>
    allowed ? read().catch((error: unknown) => { report(error); return null; }) : Promise.resolve(undefined);

  const canManageShifts = hasPermission(user.role, "branches:manage");
  const canManageFaultTypes = hasPermission(user.role, "fault-types:manage");
  const canManageEvaluations = hasPermission(user.role, "evaluations:manage");

  const [workShifts, faultCategories, faultReportCategories, taskTypes, branches, evaluations, stars, workers, service] = await Promise.all([
    // The shifts every employee picks from in their own profile (2026-12-20).
    load(canManageShifts, listWorkShifts, (error) => reportAvailabilityError("adminShifts", error)),
    // Days per category for a new maintenance card's expected completion date (2026-12-13).
    load(canManageFaultTypes, listFaultCategories, (error) => reportFaultTypeError("settings", error)),
    // What Workers pick under "Fault detected", and the alert level (2026-12-22).
    load(canManageFaultTypes, () => listFaultReportCategories(locale), (error) => reportFaultError("settings", error)),
    // Task types, evaluations and the Workers an evaluation can cover by name (2026-12-19).
    load(canManageEvaluations, listTaskTypeCards, (error) => reportExcellenceError("types", error)),
    load(canManageEvaluations, listBranchChoices, (error) => reportWorkError("branches", error)),
    load(canManageEvaluations, listEvaluations, (error) => reportExcellenceError("evaluations", error)),
    load(canManageEvaluations, loadStarValues, (error) => reportExcellenceError("stars", error)),
    load(canManageEvaluations, () => listEvaluationWorkerChoices(locale), (error) => reportExcellenceError("evaluationWorkers", error)),
    // Kilometres between periodic services, and how early the Supervisor is told (2026-12-29).
    load(canManageFaultTypes, loadServiceSettings, (error) => reportServiceError("settings", error)),
  ]);

  return (
    <AppShell locale={locale} messages={messages} activeRole={user.role} activeSettings activeAdminPage={null} user={user}>
      <TranslatedContent locale={locale}>
        <section className="account-profile-page">
          <header className="account-profile-heading">
            <div><h1>{messages.onboarding.settingsTitle}</h1><p>{messages.onboarding.settingsDescription}</p></div>
          </header>
          {workShifts !== undefined ? <WorkShiftsCard locale={locale} messages={messages} shifts={workShifts} /> : null}
          {faultCategories !== undefined ? <FaultManagementAdmin locale={locale} messages={messages} categories={faultCategories} reportCategories={faultReportCategories ?? null} service={service ?? null} /> : null}
          {taskTypes !== undefined ? <TaskEvaluationAdmin locale={locale} messages={messages} types={taskTypes} branches={branches ?? null} evaluations={evaluations ?? null} stars={stars ?? null} workers={workers ?? null} /> : null}
        </section>
      </TranslatedContent>
    </AppShell>
  );
}
