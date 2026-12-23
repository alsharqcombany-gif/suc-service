import { ClipboardIcon, FlagIcon, StarIcon } from "@/components/fleet/modal-icons";
import { AppealThresholdsSection } from "@/components/admin/appeal-thresholds-card";
import { TabbedCard } from "@/components/layout/tabs";
import { BranchEvaluationCard } from "@/components/excellence/branch-evaluation-card";
import { TaskTypesSection } from "@/components/excellence/evaluation-cards";
import type { AppealRules } from "@/features/appeals/model";
import type { BranchEvaluation, StarValues } from "@/features/excellence/evaluation";
import type { EvaluationWorkerChoice } from "@/features/excellence/evaluation-server";
import type { TaskTypeCard } from "@/features/excellence/model";
import type { BranchChoice } from "@/features/work/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

/**
 * Admin Settings → "Task and evaluation management" (user request 2026-12-19, from their mockup): one card that
 * replaces the separate "Evaluation" and "Tasks and evaluations" cards: two tabs, task types and evaluations
 * (the count tiles and the "evaluation criteria" tab were removed at the user's request, 2026-12-19). The appeal thresholds are its third tab (user request 2026-12-23).
 */
export function TaskEvaluationAdmin({ locale, messages, types, branches, evaluations, stars, workers, appealRules }: Readonly<{
  locale: Locale;
  messages: Messages;
  types: TaskTypeCard[] | null;
  branches: BranchChoice[] | null;
  evaluations: BranchEvaluation[] | null;
  stars: StarValues | null;
  workers: EvaluationWorkerChoice[] | null;
  /** undefined: not permitted, so no tab; null: could not be loaded. */
  appealRules: AppealRules | null | undefined;
}>) {
  const copy = messages.excellence.manage;
  const shared = { locale, messages, evaluations, stars, types, branches, workers };
  return (
    <TabbedCard
      id="task-evaluation-admin"
      kind="content"
      layout="bar"
      className="task-evaluation-admin"
      titleId="task-evaluation-admin-title"
      aria-labelledby="task-evaluation-admin-title"
      lead={<span className="icon-tile lg" aria-hidden="true"><ClipboardIcon /></span>}
      title={copy.title}
      description={copy.description}
      tabsLabel={copy.tabsLabel}
      tabs={[
        { key: "types", label: copy.tabs.types, icon: <ClipboardIcon />, content: <TaskTypesSection locale={locale} messages={messages} types={types} branches={branches} /> },
        { key: "evaluations", label: copy.tabs.evaluations, icon: <StarIcon />, content: <BranchEvaluationCard {...shared} /> },
        ...(appealRules !== undefined ? [{ key: "appeals" as const, label: copy.tabs.appeals, icon: <FlagIcon />, content: <AppealThresholdsSection locale={locale} messages={messages} rules={appealRules} /> }] : []),
      ]}
    />
  );
}
