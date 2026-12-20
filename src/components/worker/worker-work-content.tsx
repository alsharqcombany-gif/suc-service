import "server-only";
import { dueCounts, type AssignedTask } from "@/features/assignments/model";
import { MyWork } from "@/components/worker/my-work";
import { WorkerDashboard } from "@/components/worker/worker-dashboard";
import { OWN_TASKS_PAGE } from "@/features/work/model";
import { listOwnBranchChoice, listOwnReports, listParticipantChoices, listTaskTypeOptions, listVehicleChoices, loadWorkerDashboard, reportWorkError, workBranchIds } from "@/features/work/server";
import type { SystemRoleKey } from "@/lib/roles";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import type { ReactNode } from "react";

/** Loads the "My work" page (Worker, Car Wash): every own task, grouped by day, and the vehicles and Workers a task may involve for the add-task form. */
export async function WorkerWorkContent({ locale, messages, userId, role, branchId }: Readonly<{ locale: Locale; messages: Messages; userId: string; role: SystemRoleKey | null; branchId: string | null }>) {
  const generatedAt = new Date().toISOString();
  const branchIds = await workBranchIds(role, branchId).catch((error: unknown) => { reportWorkError("branches", error); return []; });
  const [vehicles, participants, branches, taskTypes, own] = await Promise.all([
    listVehicleChoices(branchIds).catch((error: unknown) => { reportWorkError("vehicles", error); return null; }),
    listParticipantChoices(userId, branchIds).catch((error: unknown) => { reportWorkError("participants", error); return null; }),
    listOwnBranchChoice(branchIds).catch((error: unknown) => { reportWorkError("branches", error); return null; }),
    listTaskTypeOptions(branchId, role === "carwash").catch((error: unknown) => { reportWorkError("types", error); return null; }),
    listOwnReports(userId).catch((error: unknown) => { reportWorkError("own", error); return null; }),
  ]);

  return <MyWork locale={locale} messages={messages} vehicles={vehicles} participants={participants} branches={branches} taskTypes={taskTypes} reports={own?.reports ?? null} truncated={own?.truncated ?? false} generatedAt={generatedAt} />;
}

/**
 * Loads the Worker dashboard: vehicles and fellow Workers of the same branch for the add-task form, today's figures, exact status
 * counts, and the first page of the Worker's own tasks for the "My tasks" card (the same list as "My work"; more pages on demand).
 */
export async function WorkerDashboardContent({ locale, messages, userId, role, branchId, assignments, shiftCard }: Readonly<{ locale: Locale; messages: Messages; userId: string; role: SystemRoleKey | null; branchId: string | null; assignments?: AssignedTask[] | null; shiftCard?: ReactNode }>) {
  const generatedAt = new Date().toISOString();
  const branchIds = await workBranchIds(role, branchId).catch((error: unknown) => { reportWorkError("branches", error); return []; });
  const [vehicles, participants, branches, taskTypes, data, tasks] = await Promise.all([
    listVehicleChoices(branchIds).catch((error: unknown) => { reportWorkError("vehicles", error); return null; }),
    listParticipantChoices(userId, branchIds).catch((error: unknown) => { reportWorkError("participants", error); return null; }),
    listOwnBranchChoice(branchIds).catch((error: unknown) => { reportWorkError("branches", error); return null; }),
    listTaskTypeOptions(branchId, role === "carwash").catch((error: unknown) => { reportWorkError("types", error); return null; }),
    loadWorkerDashboard(userId, Date.parse(generatedAt)).catch((error: unknown) => { reportWorkError("dashboard", error); return null; }),
    listOwnReports(userId, OWN_TASKS_PAGE).catch((error: unknown) => { reportWorkError("ownFirstPage", error); return null; }),
  ]);

  const due = assignments ? dueCounts(assignments, Date.parse(generatedAt)) : null;
  return <WorkerDashboard locale={locale} messages={messages} vehicles={vehicles} participants={participants} branches={branches} taskTypes={taskTypes} data={data} tasks={tasks ? { reports: tasks.reports, hasMore: tasks.truncated } : null} userId={userId} assignments={assignments} due={due} shiftCard={shiftCard} />;
}
