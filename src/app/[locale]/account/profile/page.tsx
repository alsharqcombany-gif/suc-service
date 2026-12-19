import { notFound } from "next/navigation";
import { AccountProfileScreen } from "@/components/auth/onboarding-screens";
import { AppShell } from "@/components/layout/app-shell";
import { requireUser } from "@/features/auth/session";
import { getLocalizedPath, isLocale } from "@/i18n/config";
import { getMessages } from "@/i18n/dictionaries";
import { loadBranchOptions } from "@/features/branches/server";
import { hasPermission } from "@/features/auth/permissions";
import { listTaskTypeCards, reportExcellenceError } from "@/features/excellence/server";
import { TaskEvaluationAdmin } from "@/components/excellence/task-evaluation-admin";
import { listEvaluations, listEvaluationWorkerChoices, loadStarValues } from "@/features/excellence/evaluation-server";
import { listBranchChoices, reportWorkError } from "@/features/work/server";
import { FaultCategoryCards } from "@/components/maintenance/fault-category-cards";
import { listFaultCategories, reportFaultTypeError } from "@/features/maintenance/fault-types-server";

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
        branchLocked={branchLocked}
        evaluations={evaluations !== undefined || faultCategories !== undefined ? (
          <>
            {faultCategories !== undefined ? <FaultCategoryCards locale={localeParam} messages={messages} categories={faultCategories} /> : null}
            {evaluations !== undefined ? <TaskEvaluationAdmin locale={localeParam} messages={messages} types={evaluations} branches={typeBranches} evaluations={branchEvaluations} stars={starValues} workers={evaluationWorkers} /> : null}
          </>
        ) : undefined}
        branchOptions={branchOptions ? (branchOptions.ok ? branchOptions : { ok: false }) : undefined}
      />
    </AppShell>
  );
}
