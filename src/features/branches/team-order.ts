import type { AssignableRole } from "../assignments/model";

/** Order of the lists on the Admin branch page (user request 2026-12-23). */

type Member = Readonly<{
  id: string;
  name: string;
  role: AssignableRole | null;
  branchSupervisor: boolean;
  vehicles: number;
  availability: Readonly<{ working: boolean }> | null;
}>;
type Vehicle = Readonly<{ plate: string; status: string; updatedAt: string }>;

const ROLE_ORDER: Readonly<Record<AssignableRole, number>> = { supervisor: 0, worker: 1, driver: 2 };

/**
 * The branch supervisor, then supervisors, workers, and drivers. Within a role: people on shift now first, then the
 * highest rating (unrated last), then the most vehicles, then the name. `role` "" keeps every role.
 */
export function orderTeam<T extends Member>(team: readonly T[], ratings: Readonly<Record<string, Readonly<{ average: number }>>>, role: AssignableRole | "" = ""): T[] {
  const roleRank = (member: T) => (member.role ? ROLE_ORDER[member.role] : 3);
  const working = (member: T) => Number(member.availability?.working ?? false);
  const rating = (member: T) => ratings[member.id]?.average ?? -1;
  return team.filter((member) => !role || member.role === role).sort((a, b) =>
    Number(b.branchSupervisor) - Number(a.branchSupervisor)
    || roleRank(a) - roleRank(b)
    || working(b) - working(a)
    || rating(b) - rating(a)
    || b.vehicles - a.vehicles
    || a.name.localeCompare(b.name, "ar"));
}

/** The most recently updated vehicle first; the plate decides between equal times. `status` "" keeps every status. */
export function orderVehicles<T extends Vehicle>(vehicles: readonly T[], status = ""): T[] {
  return vehicles.filter((vehicle) => !status || vehicle.status === status).sort((a, b) =>
    Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || a.plate.localeCompare(b.plate, "ar"));
}
