import type { Priority, Stage } from "@/features/maintenance/model";
import { isBuiltinFaultType, type BuiltinFaultType, type FaultType } from "@/features/maintenance/fault-types";
import type { WorkshopState } from "@/features/workshops/model";
import type { TripStatus } from "@/features/trips/model";

/** Badge tones by meaning (design-system badges.md). Text labels always accompany them. */

export const STAGE_TONE: Record<Stage, string> = {
  detected: "tone-info",
  to_workshop: "tone-brand",
  in_progress: "tone-warning",
  inspection: "tone-violet",
  cleaning: "tone-info",
  returning: "tone-brand",
  closed: "tone-success",
  on_hold: "tone-danger",
};

export const PRIORITY_TONE: Record<Priority, string> = { urgent: "tone-danger", high: "tone-warning", medium: "tone-brand" };

const BUILTIN_FAULT_TONE: Record<BuiltinFaultType, string> = { periodic: "tone-info", damage: "tone-warning", accident: "tone-danger" };

/** Built-in fault categories keep their tone; categories the Admin added are neutral. */
export function faultTone(key: FaultType): string {
  return isBuiltinFaultType(key) ? BUILTIN_FAULT_TONE[key] : "tone-neutral";
}

export const WORKSHOP_STATE_TONE: Record<WorkshopState, string> = { active: "tone-success", late: "tone-warning", inactive: "tone-neutral" };

export const TRIP_TONE: Record<TripStatus, string> = { active: "tone-info", late: "tone-danger", stopped: "tone-warning", completed: "tone-success" };
