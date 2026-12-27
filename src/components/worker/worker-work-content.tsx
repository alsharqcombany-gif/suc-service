import "server-only";
import { dueCounts, type AssignedTask } from "@/features/assignments/model";
import { MyWork } from "@/components/worker/my-work";
import { WorkerDashboard } from "@/components/worker/worker-dashboard";
import { MY_WORK_PAGE, OWN_TASKS_PAGE } from "@/features/work/model";
import { countOwnReports, listOwnBranchChoice, listOwnReports, listParticipantChoices, listTaskTypeOptions, listVehicleChoices, loadWorkerDashboard, reportWorkError, workBranchIds } from "@/features/work/server";
import type { SystemRoleKey } from "@/lib/roles";
import { hasPermission } from "@/features/auth/permissions";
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

/** The first page of own tasks; when a link names an older one (`?work=`), enough of them to reach it. */
async function ownWork(userId: string, focusId: string | undefined) {
  const first = await listOwnReports(userId, MY_WORK_PAGE);
  if (!focusId || !first.truncated || first.reports.some((report) => report.id === focusId)) return first;
  return listOwnReports(userId);
}

/** Loads the "My work" page (Worker, Car Wash): the newest own tasks, grouped by day (more on demand), and the vehicles and Workers a task may involve for the add-task form. */
export async function WorkerWorkContent({ locale, messages, userId, role, branchId, focusId }: Readonly<{ locale: Locale; messages: Messages; userId: string; role: SystemRoleKey | null; branchId: string | null; focusId?: string }>) {
  const generatedAt = new Date().toISOString();
  const branchIds = await workBranchIds(role, branchId).catch((error: unknown) => { reportWorkError("branches", error); return []; });
  const [vehicles, participants, branches, taskTypes, own, total, appeals] = await Promise.all([
    listVehicleChoices(branchIds).catch((error: unknown) => { reportWorkError("vehicles", error); return null; }),
    listParticipantChoices(userId, branchIds).catch((error: unknown) => { reportWorkError("participants", error); return null; }),
    listOwnBranchChoice(branchIds).catch((error: unknown) => { reportWorkError("branches", error); return null; }),
    listTaskTypeOptions(branchId, role === "carwash").catch((error: unknown) => { reportWorkError("types", error); return null; }),
    ownWork(userId, focusId).catch((error: unknown) => { reportWorkError("own", error); return null; }),
    countOwnReports(userId).catch((error: unknown) => { reportWorkError("ownCount", error); return null; }),
    workerAppeals(userId, role),
  ]);

  return (
    <TranslatedContent locale={locale}>
      <AppealsProvider value={appeals ? { state: appeals, workerId: userId } : null}>
        <MyWork locale={locale} messages={messages} vehicles={vehicles} participants={participants} branches={branches} taskTypes={taskTypes} reports={own?.reports ?? null} hasMore={own?.truncated ?? false} total={total} generatedAt={generatedAt} />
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
  const [vehicles, participants, branches, taskTypes, data, tasks, appeals] = await Promise.all([
    listVehicleChoices(branchIds).catch((error: unknown) => { reportWorkError("vehicles", error); return null; }),
    listParticipantChoices(userId, branchIds).catch((error: unknown) => { reportWorkError("participants", error); return null; }),
    listOwnBranchChoice(branchIds).catch((error: unknown) => { reportWorkError("branches", error); return null; }),
    listTaskTypeOptions(branchId, role === "carwash").catch((error: unknown) => { reportWorkError("types", error); return null; }),
    loadWorkerDashboard(userId, Date.parse(generatedAt)).catch((error: unknown) => { reportWorkError("dashboard", error); return null; }),
    listOwnReports(userId, OWN_TASKS_PAGE).catch((error: unknown) => { reportWorkError("ownFirstPage", error); return null; }),
    workerAppeals(userId, role),
  ]);

  const due = assignments ? dueCounts(assignments, Date.parse(generatedAt)) : null;
  return (
    <TranslatedContent locale={locale}>
      <AppealsProvider value={appeals ? { state: appeals, workerId: userId } : null}>
        <WorkerDashboard locale={locale} messages={messages} vehicles={vehicles} participants={participants} branches={branches} taskTypes={taskTypes} data={data} tasks={tasks ? { reports: tasks.reports, hasMore: tasks.truncated } : null} userId={userId} assignments={assignments} due={due} />
      </AppealsProvider>
    </TranslatedContent>
  );
}
