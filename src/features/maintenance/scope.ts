/**
 * What a Maintenance Supervisor may see, as conditions of a database read and never as a list of
 * vehicle ids: a list travels in the request URL, and about 430 vehicles overflowed it, so the
 * Supervisor's Trips, Cards and dashboard pages did not open at all (QA 2026-12-24).
 */

/** Whose vehicles and cards an account may see. `headsBranch`: they are the branch's own Supervisor. */
export type Scope = "all" | "none" | Readonly<{ supervisorId: string; branchId: string; headsBranch: boolean }>;

/** Embedded in a read of rows with a `vehicle_id`, so that a scope's conditions can test that vehicle. */
export const SCOPE_VEHICLE = "scope_vehicle:vehicles!vehicle_id(id)";

/** The conditions of a read that embeds `SCOPE_VEHICLE`: every `equal`, and the `or`. */
export type ScopeConditions = Readonly<{ equal: readonly (readonly [column: string, value: string])[]; or: string }>;

/** Rows with a `vehicle_id` and a `branch_id` (cards, fault reports) in scope; null when nothing is, "all" without a limit. */
export function scopeConditions(scope: Scope): ScopeConditions | null | "all" {
  if (scope === "all") return "all";
  if (scope === "none") return null;
  return {
    equal: [["scope_vehicle.branch_id", scope.branchId], ["scope_vehicle.supervisor_id", scope.supervisorId]],
    or: ["scope_vehicle.not.is.null", ...(scope.headsBranch ? [`branch_id.eq.${scope.branchId}`] : [])].join(","),
  };
}

type Filterable = { eq(column: string, value: string): unknown; or(filters: string): unknown };

/** Applies a scope's conditions to a read. */
export function withScope<Q extends Filterable>(query: Q, conditions: ScopeConditions): Q {
  let scoped = query;
  for (const [column, value] of conditions.equal) scoped = scoped.eq(column, value) as Q;
  return scoped.or(conditions.or) as Q;
}

/** The conditions of a trip read that embeds `SCOPE_VEHICLE`: the actor's own trips and those of the vehicles they supervise. */
export function ownOrSupervised(actorId: string, scope: Exclude<Scope, "all">): ScopeConditions {
  if (scope === "none") return { equal: [], or: `driver_id.eq.${actorId}` };
  return {
    // Their own branch's vehicles: all of them for the branch's Supervisor, otherwise those assigned to them.
    equal: [["scope_vehicle.branch_id", scope.branchId], ...(scope.headsBranch ? [] : [["scope_vehicle.supervisor_id", scope.supervisorId] as const])],
    or: `driver_id.eq.${actorId},scope_vehicle.not.is.null`,
  };
}
