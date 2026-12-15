import "server-only";
import { dueCounts, type AssignedTask } from "@/features/assignments/model";
import { MyWork } from "@/components/worker/my-work";
import { WorkerDashboard } from "@/components/worker/worker-dashboard";
import { listOwnBranchChoice, listOwnReports, listParticipantChoices, listTaskTypeOptions, listVehicleChoices, loadWorkerDashboard, reportWorkError } from "@/features/work/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

/** Loads the Worker's "My work" page: every own task, grouped by day, and vehicles and fellow Workers of the same branch for the add-task form. */
export async function WorkerWorkContent({ locale, messages, userId, branchId }: Readonly<{ locale: Locale; messages: Messages; userId: string; branchId: string | null }>) {
  const generatedAt = new Date().toISOString();
  const [vehicles, participants, branches, taskTypes, own] = await Promise.all([
    listVehicleChoices(branchId).catch((error: unknown) => { reportWorkError("vehicles", error); return null; }),
    listParticipantChoices(userId, branchId).catch((error: unknown) => { reportWorkError("participants", error); return null; }),
    listOwnBranchChoice(branchId).catch((error: unknown) => { reportWorkError("branches", error); return null; }),
    listTaskTypeOptions(branchId).catch((error: unknown) => { reportWorkError("types", error); return null; }),
    listOwnReports(userId).catch((error: unknown) => { reportWorkError("own", error); return null; }),
  ]);

  return <MyWork locale={locale} messages={messages} vehicles={vehicles} participants={participants} branches={branches} taskTypes={taskTypes} reports={own?.reports ?? null} truncated={own?.truncated ?? false} generatedAt={generatedAt} />;
}

/** Loads the Worker dashboard: vehicles and fellow Workers of the same branch for the add-task form, today's own tasks, and exact status counts. */
export async function WorkerDashboardContent({ locale, messages, userId, branchId, assignments }: Readonly<{ locale: Locale; messages: Messages; userId: string; branchId: string | null; assignments?: AssignedTask[] | null }>) {
  const generatedAt = new Date().toISOString();
  const [vehicles, participants, branches, taskTypes, data] = await Promise.all([
    listVehicleChoices(branchId).catch((error: unknown) => { reportWorkError("vehicles", error); return null; }),
    listParticipantChoices(userId, branchId).catch((error: unknown) => { reportWorkError("participants", error); return null; }),
    listOwnBranchChoice(branchId).catch((error: unknown) => { reportWorkError("branches", error); return null; }),
    listTaskTypeOptions(branchId).catch((error: unknown) => { reportWorkError("types", error); return null; }),
    loadWorkerDashboard(userId, Date.parse(generatedAt)).catch((error: unknown) => { reportWorkError("dashboard", error); return null; }),
  ]);

  const due = assignments ? dueCounts(assignments, Date.parse(generatedAt)) : null;
  return <WorkerDashboard locale={locale} messages={messages} vehicles={vehicles} participants={participants} branches={branches} taskTypes={taskTypes} data={data} userId={userId} assignments={assignments} due={due} />;
}
