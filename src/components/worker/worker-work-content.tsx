import "server-only";
import { dueCounts, type AssignedTask } from "@/features/assignments/model";
import { MyWork } from "@/components/worker/my-work";
import { RoadIncidentsSection } from "@/components/delays/road-incidents-section";
import { TRIP_PAGE_SIZE, tripScopeOf } from "@/features/trips/model";
import { loadMyTrips, reportTripsError } from "@/features/trips/server";
import { WorkerDashboard } from "@/components/worker/worker-dashboard";
import { MY_WORK_PAGE, OWN_TASKS_PAGE } from "@/features/work/model";
import { countOwnReports, listOwnReports, loadStartChoices, loadWorkerDashboard, reportWorkError, workBranchIds } from "@/features/work/server";
import type { SystemRoleKey } from "@/lib/roles";
import { hasPermission, permissionsForRole } from "@/features/auth/permissions";
import { loadWorkerAppeals, reportAppealError } from "@/features/appeals/server";
import { AppealsProvider } from "@/components/worker/appeal-controls";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { TranslatedContent } from "@/components/i18n/translated-content";

/** The Worker's appeals (2026-12-22): only for those who may appeal (not Car Wash); null when unavailable. */
function workerAppeals(userId: string, role: SystemRoleKey | null) {
  if (!hasPermission(role, "appeals:submit")) return Promise.resolve(null);
  return loadWorkerAppeals(userId).catch((error: unknown) => { reportAppealError("worker", error); return null; });
}

/** Read when a link names a record that is not on the first page. */
const FOCUS_PAGE = 500;

/**
 * The first pages of own tasks and own trips (undefined: a role without trips); when a link names an older one (`?work=`,
 * `?trip=`), enough of both to reach it. Each is null when it could not be read.
 */
async function ownWork(userId: string, role: SystemRoleKey | null, branchId: string | null, focusId: string | undefined, focusTripId: string | undefined) {
  const read = (long: boolean) => Promise.all([
    listOwnReports(userId, long ? FOCUS_PAGE : MY_WORK_PAGE).catch((error: unknown) => { reportWorkError("own", error); return null; }),
    hasPermission(role, "trips:own")
      ? loadMyTrips({ id: userId, unrestricted: false }, undefined, tripScopeOf(permissionsForRole(role), role), branchId, undefined, long ? FOCUS_PAGE : TRIP_PAGE_SIZE).catch((error: unknown) => { reportTripsError("page", error); return null; })
      : Promise.resolve(undefined),
  ]);
  const first = await read(false);
  const [own, trips] = first;
  const further = (focusId && own?.truncated && !own.reports.some((report) => report.id === focusId))
    || (focusTripId && trips?.page.hasMore && !trips.page.items.some((trip) => trip.id === focusTripId));
  return further ? read(true) : first;
}

/** Loads the "My work" page (Worker, Car Wash): the newest own tasks, and the Worker's own trips among them, grouped by day (more on demand), and the vehicles and Workers a task may involve for the add-task form. */
export async function WorkerWorkContent({ locale, messages, userId, role, branchId, focusId, focusTripId }: Readonly<{ locale: Locale; messages: Messages; userId: string; role: SystemRoleKey | null; branchId: string | null; focusId?: string; focusTripId?: string }>) {
  const generatedAt = new Date().toISOString();
  const branchIds = await workBranchIds(role, branchId).catch((error: unknown) => { reportWorkError("branches", error); return []; });
  const [choices, [own, trips], total, appeals] = await Promise.all([
    loadStartChoices(userId, branchId, branchIds, role === "carwash"),
    ownWork(userId, role, branchId, focusId, focusTripId),
    countOwnReports(userId).catch((error: unknown) => { reportWorkError("ownCount", error); return null; }),
    workerAppeals(userId, role),
  ]);

  return (
    <TranslatedContent locale={locale}>
      {/* Road incidents on the person's own trips (reason entry), above the list. */}
      {trips === undefined ? null : <RoadIncidentsSection locale={locale} messages={messages} />}
      <AppealsProvider value={appeals ? { state: appeals, workerId: userId } : null}>
        <MyWork locale={locale} messages={messages} {...choices} reports={own?.reports ?? null} hasMore={own?.truncated ?? false} total={total} trips={trips} generatedAt={generatedAt} />
      </AppealsProvider>
    </TranslatedContent>
  );
}

/**
 * Loads the Worker dashboard: vehicles and fellow Workers of the same branch for the add-task form, today's figures, exact status
 * counts, and the first page of the Worker's own tasks for the "My tasks" card (the same list as "My work"; more pages on demand).
 */
export async function WorkerDashboardContent({ locale, messages, userId, role, branchId, assignments }: Readonly<{ locale: Locale; messages: Messages; userId: string; role: SystemRoleKey | null; branchId: string | null; assignments?: AssignedTask[] | null }>) {
  const generatedAt = new Date().toISOString();
  const branchIds = await workBranchIds(role, branchId).catch((error: unknown) => { reportWorkError("branches", error); return []; });
  const [choices, data, tasks, appeals] = await Promise.all([
    loadStartChoices(userId, branchId, branchIds, role === "carwash"),
    loadWorkerDashboard(userId, Date.parse(generatedAt)).catch((error: unknown) => { reportWorkError("dashboard", error); return null; }),
    listOwnReports(userId, OWN_TASKS_PAGE).catch((error: unknown) => { reportWorkError("ownFirstPage", error); return null; }),
    workerAppeals(userId, role),
  ]);

  const due = assignments ? dueCounts(assignments, Date.parse(generatedAt)) : null;
  return (
    <TranslatedContent locale={locale}>
      <AppealsProvider value={appeals ? { state: appeals, workerId: userId } : null}>
        <WorkerDashboard locale={locale} messages={messages} {...choices} data={data} tasks={tasks ? { reports: tasks.reports, hasMore: tasks.truncated } : null} userId={userId} assignments={assignments} due={due} />
      </AppealsProvider>
    </TranslatedContent>
  );
}
