import "server-only";
import { dueCounts, type AssignedTask } from "@/features/assignments/model";
import { MyWork } from "@/components/worker/my-work";
import { WorkerDashboard } from "@/components/worker/worker-dashboard";
import { OWN_TASKS_PAGE } from "@/features/work/model";
import { listOwnBranchChoice, listOwnReports, listParticipantChoices, listTaskTypeOptions, listVehicleChoices, loadWorkerDashboard, reportWorkError, workBranchIds } from "@/features/work/server";
import type { SystemRoleKey } from "@/lib/roles";
import { hasPermission } from "@/features/auth/permissions";
import { loadWorkerAppeals, reportAppealError } from "@/features/appeals/server";
import { AppealsProvider } from "@/components/worker/appeal-controls";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

/** The Worker's appeals (2026-12-22): only for those who may appeal (not Car Wash); null when unavailable. */
function workerAppeals(userId: string, role: SystemRoleKey | null) {
  if (!hasPermission(role, "appeals:submit")) return Promise.resolve(null);
  return loadWorkerAppeals(userId).catch((error: unknown) => { reportAppealError("worker", error); return null; });
}

/** Loads the "My work" page (Worker, Car Wash): every own task, grouped by day, and the vehicles and Workers a task may involve for the add-task form. */
export async function WorkerWorkContent({ locale, messages, userId, role, branchId }: Readonly<{ locale: Locale; messages: Messages; userId: string; role: SystemRoleKey | null; branchId: string | null }>) {
  const generatedAt = new Date().toISOString();
  const branchIds = await workBranchIds(role, branchId).catch((error: unknown) => { reportWorkError("branches", error); return []; });
  const [vehicles, participants, branches, taskTypes, own, appeals] = await Promise.all([
    listVehicleChoices(branchIds).catch((error: unknown) => { reportWorkError("vehicles", error); return null; }),
    listParticipantChoices(userId, branchIds).catch((error: unknown) => { reportWorkError("participants", error); return null; }),
    listOwnBranchChoice(branchIds).catch((error: unknown) => { reportWorkError("branches", error); return null; }),
    listTaskTypeOptions(branchId, role === "carwash").catch((error: unknown) => { reportWorkError("types", error); return null; }),
    listOwnReports(userId).catch((error: unknown) => { reportWorkError("own", error); return null; }),
    workerAppeals(userId, role),
  ]);

  return (
    <AppealsProvider value={appeals ? { state: appeals, workerId: userId, now: Date.parse(generatedAt) } : null}>
      <MyWork locale={locale} messages={messages} vehicles={vehicles} participants={participants} branches={branches} taskTypes={taskTypes} reports={own?.reports ?? null} truncated={own?.truncated ?? false} generatedAt={generatedAt} />
    </AppealsProvider>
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
    <AppealsProvider value={appeals ? { state: appeals, workerId: userId, now: Date.parse(generatedAt) } : null}>
      <WorkerDashboard locale={locale} messages={messages} vehicles={vehicles} participants={participants} branches={branches} taskTypes={taskTypes} data={data} tasks={tasks ? { reports: tasks.reports, hasMore: tasks.truncated } : null} userId={userId} assignments={assignments} due={due} />
    </AppealsProvider>
  );
}
