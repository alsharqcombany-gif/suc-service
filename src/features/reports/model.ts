/**
 * Branch daily report: one row per (day, branch), calculated only from stored
 * records. Pure functions; data access lives in ./server.ts.
 *
 * Definitions (also shown to users, see `reportsPage.definitions`):
 * - Days are calendar days in Asia/Riyadh (UTC+3, no daylight saving).
 * - Snapshot metrics describe the end of the day, or "now" for today.
 * - Vehicle metrics use each vehicle's current branch (branch moves have no
 *   history). Card, task, and financial metrics use the card's branch. Trips
 *   use the trip's branch, or its vehicle's branch when the trip has none.
 * - "Delayed" is not reported: its definition is an open business rule (a
 *   waiting card with a valid reason is not delayed). "Overdue" means an open
 *   card past its due date, which is a stored fact.
 * - Ratings, delayed trips, and notes have no data source and are not reported.
 */

export const REPORT_TIME_ZONE = "Asia/Riyadh";
/** Asia/Riyadh has a fixed UTC+3 offset (no daylight saving). */
const RIYADH_OFFSET_MS = 3 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export const DEFAULT_RANGE_DAYS = 30;
export const MAX_RANGE_DAYS = 92;

export const REPORT_FOCUSES = ["general", "drivers", "workers"] as const;
export type ReportFocus = (typeof REPORT_FOCUSES)[number];

export function isReportFocus(value: unknown): value is ReportFocus {
  return typeof value === "string" && (REPORT_FOCUSES as readonly string[]).includes(value);
}

// ── Days ────────────────────────────────────────────────────────────────────

const DATE_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Calendar day (YYYY-MM-DD) in Asia/Riyadh for an instant. */
export function riyadhDateKey(at: number): string {
  return new Date(at + RIYADH_OFFSET_MS).toISOString().slice(0, 10);
}

/** Start of a Riyadh calendar day, as epoch milliseconds; null for an invalid key. */
export function riyadhDayStart(key: string): number | null {
  const match = DATE_KEY.exec(key);
  if (!match) return null;
  const utc = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  // Reject rollovers such as 2026-02-31.
  if (new Date(utc).toISOString().slice(0, 10) !== key) return null;
  return utc - RIYADH_OFFSET_MS;
}

export function addDays(key: string, days: number): string {
  const start = riyadhDayStart(key);
  if (start === null) throw new RangeError(`invalid date key ${key}`);
  return riyadhDateKey(start + days * DAY_MS);
}

/** Formats a day key for display (weekday derived from the date), without shifting it through a time zone. */
export function formatDayKey(key: string, locale: string, options: Intl.DateTimeFormatOptions = { day: "2-digit", month: "2-digit", year: "numeric" }): string {
  const start = riyadhDayStart(key);
  if (start === null) return key;
  return new Intl.DateTimeFormat(locale, { ...options, timeZone: REPORT_TIME_ZONE }).format(start + 12 * 60 * 60 * 1000);
}

export type ReportRange = Readonly<{ from: string; to: string }>;

/**
 * Normalizes a requested range: defaults to the last DEFAULT_RANGE_DAYS days,
 * never ends after today, starts no later than it ends, and spans at most
 * MAX_RANGE_DAYS days (the start is moved forward when it is longer).
 */
export function normalizeRange(input: { from?: unknown; to?: unknown }, now: number): ReportRange & { adjusted: boolean } {
  const today = riyadhDateKey(now);
  const validKey = (value: unknown) => (typeof value === "string" && riyadhDayStart(value) !== null ? value : null);
  const requestedTo = validKey(input.to);
  const requestedFrom = validKey(input.from);
  let to = requestedTo && requestedTo < today ? requestedTo : today;
  let from = requestedFrom ?? addDays(to, -(DEFAULT_RANGE_DAYS - 1));
  if (from > to) [from, to] = [to, from];
  const earliest = addDays(to, -(MAX_RANGE_DAYS - 1));
  if (from < earliest) from = earliest;
  const adjusted = (requestedTo !== null && requestedTo !== to) || (requestedFrom !== null && requestedFrom !== from);
  return { from, to, adjusted };
}

/** Day keys from `from` to `to`, inclusive. */
export function daysInRange(range: ReportRange): string[] {
  const days: string[] = [];
  for (let day = range.from; day <= range.to; day = addDays(day, 1)) days.push(day);
  return days;
}

// ── Inputs (already parsed from database rows) ─────────────────────────────

export type ReportBranch = Readonly<{ id: string; name: string }>;
export type ReportVehicle = Readonly<{ id: string; branchId: string; createdAt: number }>;
export type ReportCard = Readonly<{
  id: string;
  vehicleId: string;
  branchId: string;
  openedAt: number;
  closedAt: number | null;
  dueAt: number | null;
  /** Who opened / closed the card (monthly employee report). */
  openedBy?: string | null;
  closedBy?: string | null;
  /** Present only when financial data was loaded. */
  estimatedCostSar?: number | null;
  paidSar?: number;
}>;
export type ReportTrip = Readonly<{
  id: string;
  driverId: string;
  branchId: string | null;
  vehicleId: string | null;
  startedAt: number | null;
  endedAt: number | null;
}>;
export type ReportTask = Readonly<{ branchId: string; completedAt: number; completedBy?: string | null }>;

export type ReportInput = Readonly<{
  range: ReportRange;
  now: number;
  branches: readonly ReportBranch[];
  vehicles: readonly ReportVehicle[];
  cards: readonly ReportCard[];
  trips: readonly ReportTrip[];
  tasks: readonly ReportTask[];
  includeFinancial: boolean;
}>;

// ── Output ──────────────────────────────────────────────────────────────────

export type ReportFinancials = Readonly<{
  /** Sum of estimated cost of cards opened that day (cards with an estimate only); null when none has one. */
  estimatedCostSar: number | null;
  /** Amount paid so far on cards opened that day. */
  paidToDateSar: number;
  /** Estimated cost minus paid, for cards opened that day that have an estimate; null when none has one. */
  outstandingSar: number | null;
  /** Cards opened that day with no cost estimate (excluded from estimate and outstanding). */
  cardsWithoutEstimate: number;
}>;

export type ReportRow = Readonly<{
  /** Stable row id: `${date}:${branchId}`. */
  id: string;
  date: string;
  branchId: string;
  branchName: string;
  // Fleet (snapshot at end of day, vehicle's branch)
  totalVehicles: number;
  operationalVehicles: number;
  vehiclesInMaintenance: number;
  vehiclesWithOverdueCards: number;
  // Trips (that day)
  completedTrips: number;
  startedTrips: number;
  driversWithTrips: number;
  // Maintenance (card's branch)
  openCards: number;
  cardsOpened: number;
  cardsClosed: number;
  tasksCompleted: number;
  financial: ReportFinancials | null;
}>;

export type ReportTotals = Readonly<{
  completedTrips: number;
  startedTrips: number;
  cardsOpened: number;
  cardsClosed: number;
  tasksCompleted: number;
  /** Latest day in the range, across the reported branches. */
  latest: Readonly<{ date: string; totalVehicles: number; vehiclesInMaintenance: number; vehiclesWithOverdueCards: number; openCards: number }>;
  financial: ReportFinancials | null;
}>;

export type BranchDailyReport = Readonly<{
  range: ReportRange;
  rows: ReportRow[];
  totals: ReportTotals;
  /** Trips with neither a branch nor a vehicle branch: not attributable, so not counted. */
  unattributedTrips: number;
  /** Distinct people with a trip in progress at some point in the range, per branch and across the listed branches. */
  peopleWithTrips: Readonly<Record<string, number>>;
  peopleWithTripsTotal: number;
}>;

function money(value: number): number {
  return Math.round(value * 100) / 100;
}

export function sumFinancials(cards: readonly ReportCard[]): ReportFinancials {
  let estimate = 0;
  let outstanding = 0;
  let paid = 0;
  let estimated = 0;
  for (const card of cards) {
    const paidSar = card.paidSar ?? 0;
    paid += paidSar;
    if (card.estimatedCostSar == null) continue;
    estimated += 1;
    estimate += card.estimatedCostSar;
    outstanding += card.estimatedCostSar - paidSar;
  }
  return {
    estimatedCostSar: estimated > 0 ? money(estimate) : null,
    paidToDateSar: money(paid),
    outstandingSar: estimated > 0 ? money(outstanding) : null,
    cardsWithoutEstimate: cards.length - estimated,
  };
}

const within = (at: number | null, start: number, end: number) => at !== null && at >= start && at < end;
/** Open at instant `at`: opened before it and not closed by then. */
const openAt = (card: ReportCard, at: number) => card.openedAt < at && (card.closedAt === null || card.closedAt >= at);

export function buildBranchDailyReport(input: ReportInput): BranchDailyReport {
  const { range, now, branches } = input;
  const days = daysInRange(range);
  const vehicleBranch = new Map(input.vehicles.map((vehicle) => [vehicle.id, vehicle.branchId]));

  const vehiclesBy = groupBy(input.vehicles, (vehicle) => vehicle.branchId);
  const cardsByVehicleBranch = groupBy(input.cards, (card) => vehicleBranch.get(card.vehicleId));
  const cardsByBranch = groupBy(input.cards, (card) => card.branchId);
  const tasksByBranch = groupBy(input.tasks, (task) => task.branchId);
  let unattributedTrips = 0;
  const tripsByBranch = groupBy(input.trips, (trip) => {
    const branch = trip.branchId ?? (trip.vehicleId ? vehicleBranch.get(trip.vehicleId) : undefined);
    if (!branch) unattributedTrips += 1;
    return branch;
  });

  const rows: ReportRow[] = [];
  for (const day of days) {
    const start = riyadhDayStart(day)!;
    const end = start + DAY_MS;
    const snapshotAt = Math.min(end, now);
    for (const branch of branches) {
      const vehicles = (vehiclesBy.get(branch.id) ?? []).filter((vehicle) => vehicle.createdAt < snapshotAt);
      const registered = new Set(vehicles.map((vehicle) => vehicle.id));
      const fleetCards = (cardsByVehicleBranch.get(branch.id) ?? []).filter((card) => registered.has(card.vehicleId) && openAt(card, snapshotAt));
      const inMaintenance = new Set(fleetCards.map((card) => card.vehicleId));
      const overdue = new Set(fleetCards.filter((card) => card.dueAt !== null && card.dueAt < snapshotAt).map((card) => card.vehicleId));

      const branchCards = cardsByBranch.get(branch.id) ?? [];
      const opened = branchCards.filter((card) => within(card.openedAt, start, end));
      const trips = tripsByBranch.get(branch.id) ?? [];
      const activeDrivers = new Set(
        trips.filter((trip) => trip.startedAt !== null && trip.startedAt < end && (trip.endedAt === null || trip.endedAt >= start)).map((trip) => trip.driverId),
      );

      rows.push({
        id: `${day}:${branch.id}`,
        date: day,
        branchId: branch.id,
        branchName: branch.name,
        totalVehicles: registered.size,
        operationalVehicles: registered.size - inMaintenance.size,
        vehiclesInMaintenance: inMaintenance.size,
        vehiclesWithOverdueCards: overdue.size,
        completedTrips: trips.filter((trip) => within(trip.endedAt, start, end)).length,
        startedTrips: trips.filter((trip) => within(trip.startedAt, start, end)).length,
        driversWithTrips: activeDrivers.size,
        openCards: branchCards.filter((card) => openAt(card, snapshotAt)).length,
        cardsOpened: opened.length,
        cardsClosed: branchCards.filter((card) => within(card.closedAt, start, end)).length,
        tasksCompleted: (tasksByBranch.get(branch.id) ?? []).filter((task) => within(task.completedAt, start, end)).length,
        financial: input.includeFinancial ? sumFinancials(opened) : null,
      });
    }
  }

  const rangeOpen = riyadhDayStart(range.from)!;
  const rangeClose = riyadhDayStart(range.to)! + DAY_MS;
  const peopleWithTrips: Record<string, number> = {};
  const everyone = new Set<string>();
  for (const branch of branches) {
    const people = new Set(
      (tripsByBranch.get(branch.id) ?? [])
        .filter((trip) => trip.startedAt !== null && trip.startedAt < rangeClose && (trip.endedAt === null || trip.endedAt >= rangeOpen))
        .map((trip) => trip.driverId),
    );
    peopleWithTrips[branch.id] = people.size;
    people.forEach((person) => everyone.add(person));
  }

  const latestRows = rows.filter((row) => row.date === range.to);
  const sum = (pick: (row: ReportRow) => number, source: readonly ReportRow[] = rows) => source.reduce((total, row) => total + pick(row), 0);
  const branchIds = new Set(branches.map((branch) => branch.id));
  const rangeStart = riyadhDayStart(range.from)!;
  const rangeEnd = riyadhDayStart(range.to)! + DAY_MS;

  return {
    range: { from: range.from, to: range.to },
    rows,
    unattributedTrips,
    peopleWithTrips,
    peopleWithTripsTotal: everyone.size,
    totals: {
      completedTrips: sum((row) => row.completedTrips),
      startedTrips: sum((row) => row.startedTrips),
      cardsOpened: sum((row) => row.cardsOpened),
      cardsClosed: sum((row) => row.cardsClosed),
      tasksCompleted: sum((row) => row.tasksCompleted),
      latest: {
        date: range.to,
        totalVehicles: sum((row) => row.totalVehicles, latestRows),
        vehiclesInMaintenance: sum((row) => row.vehiclesInMaintenance, latestRows),
        vehiclesWithOverdueCards: sum((row) => row.vehiclesWithOverdueCards, latestRows),
        openCards: sum((row) => row.openCards, latestRows),
      },
      financial: input.includeFinancial
        ? sumFinancials(input.cards.filter((card) => branchIds.has(card.branchId) && within(card.openedAt, rangeStart, rangeEnd)))
        : null,
    },
  };
}

function groupBy<T>(items: readonly T[], keyOf: (item: T) => string | undefined): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    if (key === undefined) continue;
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

// ── Columns and sorting (shared by the table and its tests) ────────────────

export const REPORT_COLUMN_GROUPS = ["primary", "drivers", "workers", "financial"] as const;
export type ReportColumnGroup = (typeof REPORT_COLUMN_GROUPS)[number];

export type ReportColumnId =
  | "date" | "branch"
  | "totalVehicles" | "operationalVehicles" | "vehiclesInMaintenance" | "vehiclesWithOverdueCards" | "completedTrips"
  | "driversWithTrips" | "startedTrips"
  | "tasksCompleted" | "cardsOpened" | "cardsClosed"
  | "estimatedCostSar" | "paidToDateSar" | "outstandingSar";

export type ReportColumn = Readonly<{
  id: ReportColumnId;
  group: ReportColumnGroup;
  kind: "date" | "text" | "count" | "money";
  /** Always shown; cannot be hidden. */
  locked?: boolean;
  /** Shown until the user hides it. */
  defaultVisible: boolean;
  value: (row: ReportRow) => string | number | null;
}>;

export const REPORT_COLUMNS: readonly ReportColumn[] = [
  { id: "date", group: "primary", kind: "date", locked: true, defaultVisible: true, value: (row) => row.date },
  { id: "branch", group: "primary", kind: "text", locked: true, defaultVisible: true, value: (row) => row.branchName },
  { id: "totalVehicles", group: "primary", kind: "count", defaultVisible: true, value: (row) => row.totalVehicles },
  { id: "operationalVehicles", group: "primary", kind: "count", defaultVisible: true, value: (row) => row.operationalVehicles },
  { id: "vehiclesInMaintenance", group: "primary", kind: "count", defaultVisible: true, value: (row) => row.vehiclesInMaintenance },
  { id: "vehiclesWithOverdueCards", group: "primary", kind: "count", defaultVisible: true, value: (row) => row.vehiclesWithOverdueCards },
  { id: "completedTrips", group: "primary", kind: "count", defaultVisible: true, value: (row) => row.completedTrips },
  { id: "driversWithTrips", group: "drivers", kind: "count", defaultVisible: true, value: (row) => row.driversWithTrips },
  { id: "startedTrips", group: "drivers", kind: "count", defaultVisible: true, value: (row) => row.startedTrips },
  { id: "tasksCompleted", group: "workers", kind: "count", defaultVisible: true, value: (row) => row.tasksCompleted },
  { id: "cardsOpened", group: "workers", kind: "count", defaultVisible: false, value: (row) => row.cardsOpened },
  { id: "cardsClosed", group: "workers", kind: "count", defaultVisible: false, value: (row) => row.cardsClosed },
  { id: "estimatedCostSar", group: "financial", kind: "money", defaultVisible: true, value: (row) => row.financial?.estimatedCostSar ?? null },
  { id: "paidToDateSar", group: "financial", kind: "money", defaultVisible: true, value: (row) => row.financial?.paidToDateSar ?? null },
  { id: "outstandingSar", group: "financial", kind: "money", defaultVisible: true, value: (row) => row.financial?.outstandingSar ?? null },
];

/** Column groups a focus offers: driver columns only in driver reports, worker columns only in worker reports. */
export function groupsForFocus(focus: ReportFocus, includeFinancial: boolean): ReportColumnGroup[] {
  const groups: ReportColumnGroup[] = ["primary"];
  if (focus === "drivers") groups.push("drivers");
  if (focus === "workers") groups.push("workers");
  if (includeFinancial) groups.push("financial");
  return groups;
}

export function availableColumns(focus: ReportFocus, includeFinancial: boolean): ReportColumn[] {
  const groups = groupsForFocus(focus, includeFinancial);
  return REPORT_COLUMNS.filter((column) => groups.includes(column.group));
}

export type SortDirection = "asc" | "desc";
export type ReportSort = Readonly<{ column: ReportColumnId; direction: SortDirection }>;
export const DEFAULT_SORT: ReportSort = { column: "date", direction: "desc" };

/**
 * Sorts rows by a column: dates chronologically, counts and amounts
 * numerically, text with the locale's collation. Missing values always sort
 * last; ties fall back to newest date, then branch name.
 */
export function sortRows(rows: readonly ReportRow[], sort: ReportSort, locale: string): ReportRow[] {
  const column = REPORT_COLUMNS.find((candidate) => candidate.id === sort.column) ?? REPORT_COLUMNS[0];
  const collator = new Intl.Collator(locale);
  const factor = sort.direction === "asc" ? 1 : -1;
  const compareValues = (a: string | number | null, b: string | number | null) => {
    if (a === null || b === null) return 0;
    if (typeof a === "number" && typeof b === "number") return a - b;
    return column.kind === "text" ? collator.compare(String(a), String(b)) : String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
  };
  return [...rows].sort((left, right) => {
    const a = column.value(left);
    const b = column.value(right);
    if (a === null && b !== null) return 1;
    if (b === null && a !== null) return -1;
    const primary = compareValues(a, b) * factor;
    if (primary !== 0) return primary;
    if (left.date !== right.date) return left.date < right.date ? 1 : -1;
    return collator.compare(left.branchName, right.branchName);
  });
}

// ── Months (the page reports one calendar month at a time) ─────────────────

const MONTH_KEY = /^(\d{4})-(\d{2})$/;
/** Earliest month offered: nothing in the system predates it. */
const EARLIEST_MONTH = "2026-01";

export function currentMonthKey(now: number): string {
  return riyadhDateKey(now).slice(0, 7);
}

/** A valid YYYY-MM month no later than the current one (Riyadh); otherwise the current month. */
export function parseMonthKey(value: unknown, now: number): string {
  const current = currentMonthKey(now);
  if (typeof value !== "string") return current;
  const match = MONTH_KEY.exec(value);
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 12) return current;
  if (value > current) return current;
  return value < EARLIEST_MONTH ? EARLIEST_MONTH : value;
}

export function shiftMonth(key: string, delta: number): string {
  const [year, month] = key.split("-").map(Number);
  const index = year * 12 + (month - 1) + delta;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

export function isEarliestMonth(key: string): boolean {
  return key <= EARLIEST_MONTH;
}

/** The month's days, ending today for the current month. */
export function monthRange(key: string, now: number): ReportRange {
  const from = `${key}-01`;
  const last = addDays(`${shiftMonth(key, 1)}-01`, -1);
  const today = riyadhDateKey(now);
  return { from, to: last < today ? last : today };
}

/** Months from the earliest offered to the current one, newest first. */
export function selectableMonths(now: number): string[] {
  const months: string[] = [];
  for (let key = currentMonthKey(now); key >= EARLIEST_MONTH; key = shiftMonth(key, -1)) months.push(key);
  return months;
}

// ── Monthly employee report (Employees tab) ────────────────────────────────

/** Business roles covered by the employee report; Admin and Developer are not staff. */
export const EMPLOYEE_ROLES = ["supervisor", "worker", "driver", "followup", "applications"] as const;
export type EmployeeRole = (typeof EMPLOYEE_ROLES)[number];

export function isEmployeeRole(value: unknown): value is EmployeeRole {
  return typeof value === "string" && (EMPLOYEE_ROLES as readonly string[]).includes(value);
}

/** An employee account; `branchId` is the server-held branch (null when none is set). */
export type ReportEmployee = Readonly<{ id: string; name: string; role: EmployeeRole; branchId: string | null }>;
/** A Worker task finished during the month. */
export type ReportWorkerTask = Readonly<{ workerId: string; status: "pending" | "approved" | "rejected" | "recorded"; rating: number | null }>;
/** An assigned task completed during the month. */
export type ReportAssignedTask = Readonly<{ branchId: string; completedBy: string | null; completedAt: number }>;

export type EmployeeMonthRow = Readonly<{
  id: string;
  name: string;
  role: EmployeeRole;
  branchId: string | null;
  branchName: string | null;
  // Trips the person made (as driver or tracked field staff)
  tripsStarted: number;
  tripsCompleted: number;
  /** Time on trips within the month, in hours (one decimal); an open trip counts until now. */
  tripHours: number;
  // Maintenance cards and tasks
  cardsOpened: number;
  cardsClosed: number;
  maintenanceTasks: number;
  // Worker work reports (finished = pending or approved, as in the excellence rankings)
  workFinished: number;
  workApproved: number;
  workPending: number;
  workRejected: number;
  /** Average rating of the month's approved, rated tasks (one decimal); null when none. */
  rating: number | null;
  assignedCompleted: number;
}>;

export type EmployeeReportInput = Readonly<{
  range: ReportRange;
  now: number;
  locale: string;
  employees: readonly ReportEmployee[];
  branches: readonly ReportBranch[];
  trips: readonly ReportTrip[];
  cards: readonly ReportCard[];
  tasks: readonly ReportTask[];
  workerTasks: readonly ReportWorkerTask[];
  assigned: readonly ReportAssignedTask[];
}>;

const roundTo1 = (value: number) => Math.round(value * 10) / 10;

/** One row per employee for the month; sorted by branch, then role, then name. */
export function buildEmployeeMonthRows(input: EmployeeReportInput): EmployeeMonthRow[] {
  const start = riyadhDayStart(input.range.from)!;
  const end = Math.min(riyadhDayStart(input.range.to)! + DAY_MS, input.now);
  const branchName = new Map(input.branches.map((branch) => [branch.id, branch.name]));
  const tripsBy = groupBy(input.trips, (trip) => trip.driverId);
  const workBy = groupBy(input.workerTasks, (task) => task.workerId);
  const count = <T>(items: readonly T[], test: (item: T) => boolean) => items.reduce((total, item) => total + (test(item) ? 1 : 0), 0);

  const rows = input.employees.map((employee): EmployeeMonthRow => {
    const trips = tripsBy.get(employee.id) ?? [];
    const work = workBy.get(employee.id) ?? [];
    const ratings = work.filter((task) => task.status === "approved" && task.rating !== null).map((task) => task.rating!);
    const tripMs = trips.reduce((total, trip) => {
      if (trip.startedAt === null) return total;
      const from = Math.max(trip.startedAt, start);
      const to = Math.min(trip.endedAt ?? input.now, end);
      return total + Math.max(0, to - from);
    }, 0);
    return {
      id: employee.id,
      name: employee.name,
      role: employee.role,
      branchId: employee.branchId,
      branchName: employee.branchId ? branchName.get(employee.branchId) ?? null : null,
      tripsStarted: count(trips, (trip) => within(trip.startedAt, start, end)),
      tripsCompleted: count(trips, (trip) => within(trip.endedAt, start, end)),
      tripHours: roundTo1(tripMs / (60 * 60 * 1000)),
      cardsOpened: count(input.cards, (card) => card.openedBy === employee.id && within(card.openedAt, start, end)),
      cardsClosed: count(input.cards, (card) => card.closedBy === employee.id && within(card.closedAt, start, end)),
      maintenanceTasks: count(input.tasks, (task) => task.completedBy === employee.id && within(task.completedAt, start, end)),
      workFinished: count(work, (task) => task.status === "pending" || task.status === "approved" || task.status === "recorded"),
      workApproved: count(work, (task) => task.status === "approved"),
      workPending: count(work, (task) => task.status === "pending"),
      workRejected: count(work, (task) => task.status === "rejected"),
      rating: ratings.length ? roundTo1(ratings.reduce((total, value) => total + value, 0) / ratings.length) : null,
      assignedCompleted: count(input.assigned, (task) => task.completedBy === employee.id && within(task.completedAt, start, end)),
    };
  });

  const collator = new Intl.Collator(input.locale);
  return rows.sort((a, b) =>
    (a.branchName === null ? 1 : 0) - (b.branchName === null ? 1 : 0)
    || collator.compare(a.branchName ?? "", b.branchName ?? "")
    || EMPLOYEE_ROLES.indexOf(a.role) - EMPLOYEE_ROLES.indexOf(b.role)
    || collator.compare(a.name, b.name)
    || a.id.localeCompare(b.id));
}

/** Workers with approved tasks this month: most approved first, then higher rating (the monthly ranking rule). */
export function topWorkers(rows: readonly EmployeeMonthRow[], limit: number, locale: string): EmployeeMonthRow[] {
  return rows
    .filter((row) => row.role === "worker" && row.workApproved > 0)
    .sort((a, b) => b.workApproved - a.workApproved || (b.rating ?? -1) - (a.rating ?? -1) || a.name.localeCompare(b.name, locale))
    .slice(0, limit);
}

// ── Monthly branch report (Branches tab) ───────────────────────────────────

export type BranchMonthFigures = Readonly<{
  // Fleet at the end of the month (or now for the current month), vehicle's current branch
  totalVehicles: number;
  operationalVehicles: number;
  vehiclesInMaintenance: number;
  vehiclesWithOverdueCards: number;
  // Maintenance, card's branch
  openCards: number;
  cardsOpened: number;
  cardsClosed: number;
  tasksCompleted: number;
  // Trips
  tripsStarted: number;
  completedTrips: number;
  peopleWithTrips: number;
  // Staff, by each employee's server-held branch
  employees: number;
  workFinished: number;
  workApproved: number;
  assignedCompleted: number;
  /** Cards opened during the month. */
  financial: ReportFinancials | null;
}>;

export type BranchMonthRow = BranchMonthFigures & Readonly<{ branchId: string; branchName: string }>;
export type BranchMonthSummary = Readonly<{ rows: BranchMonthRow[]; totals: BranchMonthFigures }>;

function addFinancials(rows: readonly (ReportFinancials | null)[]): ReportFinancials | null {
  const present = rows.filter((row): row is ReportFinancials => row !== null);
  if (present.length === 0) return null;
  const sumOf = (pick: (row: ReportFinancials) => number | null) => {
    const values = present.map(pick).filter((value): value is number => value !== null);
    return values.length ? money(values.reduce((total, value) => total + value, 0)) : null;
  };
  return {
    estimatedCostSar: sumOf((row) => row.estimatedCostSar),
    paidToDateSar: sumOf((row) => row.paidToDateSar) ?? 0,
    outstandingSar: sumOf((row) => row.outstandingSar),
    cardsWithoutEstimate: present.reduce((total, row) => total + row.cardsWithoutEstimate, 0),
  };
}

/** Every figure per branch for the report's month, plus totals across the listed branches. */
export function summarizeBranchMonth(input: Readonly<{
  report: BranchDailyReport;
  includeFinancial: boolean;
  employees: readonly EmployeeMonthRow[];
  assigned: readonly ReportAssignedTask[];
}>): BranchMonthSummary {
  const { report, includeFinancial } = input;
  const byBranch = groupBy(report.rows, (row) => row.branchId);
  const staffBy = groupBy(input.employees, (row) => row.branchId ?? undefined);
  const assignedBy = groupBy(input.assigned, (task) => task.branchId);
  const rows: BranchMonthRow[] = [...byBranch.values()].map((days) => {
    const last = days.find((row) => row.date === report.range.to) ?? days[days.length - 1];
    const staff = staffBy.get(last.branchId) ?? [];
    const daySum = (pick: (row: ReportRow) => number) => days.reduce((total, row) => total + pick(row), 0);
    return {
      branchId: last.branchId,
      branchName: last.branchName,
      totalVehicles: last.totalVehicles,
      operationalVehicles: last.operationalVehicles,
      vehiclesInMaintenance: last.vehiclesInMaintenance,
      vehiclesWithOverdueCards: last.vehiclesWithOverdueCards,
      openCards: last.openCards,
      cardsOpened: daySum((row) => row.cardsOpened),
      cardsClosed: daySum((row) => row.cardsClosed),
      tasksCompleted: daySum((row) => row.tasksCompleted),
      tripsStarted: daySum((row) => row.startedTrips),
      completedTrips: daySum((row) => row.completedTrips),
      peopleWithTrips: report.peopleWithTrips[last.branchId] ?? 0,
      employees: staff.length,
      workFinished: staff.reduce((total, row) => total + row.workFinished, 0),
      workApproved: staff.reduce((total, row) => total + row.workApproved, 0),
      assignedCompleted: (assignedBy.get(last.branchId) ?? []).length,
      financial: includeFinancial ? addFinancials(days.map((row) => row.financial)) : null,
    };
  });
  const sum = (pick: (row: BranchMonthRow) => number) => rows.reduce((total, row) => total + pick(row), 0);
  return {
    rows,
    totals: {
      totalVehicles: sum((row) => row.totalVehicles),
      operationalVehicles: sum((row) => row.operationalVehicles),
      vehiclesInMaintenance: sum((row) => row.vehiclesInMaintenance),
      vehiclesWithOverdueCards: sum((row) => row.vehiclesWithOverdueCards),
      openCards: sum((row) => row.openCards),
      cardsOpened: sum((row) => row.cardsOpened),
      cardsClosed: sum((row) => row.cardsClosed),
      tasksCompleted: sum((row) => row.tasksCompleted),
      tripsStarted: sum((row) => row.tripsStarted),
      completedTrips: sum((row) => row.completedTrips),
      // A person can travel for several branches: count each person once.
      peopleWithTrips: report.peopleWithTripsTotal,
      employees: sum((row) => row.employees),
      workFinished: sum((row) => row.workFinished),
      workApproved: sum((row) => row.workApproved),
      assignedCompleted: sum((row) => row.assignedCompleted),
      financial: includeFinancial ? addFinancials(rows.map((row) => row.financial)) : null,
    },
  };
}

// ── Page state (tab, month, filters) carried in the URL ────────────────────

export const REPORT_TABS = ["overview", "employees", "accounts"] as const;
export type ReportTab = (typeof REPORT_TABS)[number];
export const DEFAULT_REPORT_TAB: ReportTab = "overview";

export function isReportTab(value: unknown): value is ReportTab {
  return typeof value === "string" && (REPORT_TABS as readonly string[]).includes(value);
}

export function reportsHref(state: Readonly<{ tab: ReportTab; month: string; branch?: string | null; focus?: ReportFocus; role?: EmployeeRole | null }>): string {
  const params = new URLSearchParams({ tab: state.tab, month: state.month });
  if (state.branch) params.set("branch", state.branch);
  if (state.role) params.set("role", state.role);
  if (state.focus && state.focus !== "general") params.set("focus", state.focus);
  return `/reports?${params.toString()}`;
}

/** "December 2026" in the page's language. */
export function formatMonthKey(key: string, locale: string): string {
  const [year, month] = key.split("-").map(Number);
  return new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" }).format(Date.UTC(year, month - 1, 15));
}

export type DayMonthRow = Readonly<{
  date: string;
  /** False for days after today (or with no rows yet): shown empty. */
  recorded: boolean;
  totalVehicles: number;
  operationalVehicles: number;
  vehiclesInMaintenance: number;
  vehiclesWithOverdueCards: number;
  openCards: number;
  cardsOpened: number;
  cardsClosed: number;
  tasksCompleted: number;
  startedTrips: number;
  completedTrips: number;
  /** Summed per branch: a driver with trips in two branches that day counts twice. */
  driversWithTrips: number;
  financial: ReportFinancials | null;
  /** Outstanding on cards opened from the 1st through this day; null before any card has an estimate. */
  runningOutstandingSar: number | null;
}>;

export type DayMonthSummary = Readonly<{
  rows: DayMonthRow[];
  /** Flows summed over the month; fleet figures from the last recorded day. */
  totals: Omit<DayMonthRow, "date" | "recorded" | "runningOutstandingSar">;
}>;

/** Every day of the month, in order, with the listed branches added together. */
export function summarizeMonthDays(rows: readonly ReportRow[], month: string): DayMonthSummary {
  const byDay = groupBy(rows, (row) => row.date);
  const last = addDays(`${shiftMonth(month, 1)}-01`, -1);
  const sum = (items: readonly ReportRow[], pick: (row: ReportRow) => number) => items.reduce((total, row) => total + pick(row), 0);
  let running: number | null = null;
  const days: DayMonthRow[] = daysInRange({ from: `${month}-01`, to: last }).map((date) => {
    const items = byDay.get(date) ?? [];
    const financial = addFinancials(items.map((row) => row.financial));
    if (financial?.outstandingSar != null) running = money((running ?? 0) + financial.outstandingSar);
    return {
      date,
      recorded: items.length > 0,
      totalVehicles: sum(items, (row) => row.totalVehicles),
      operationalVehicles: sum(items, (row) => row.operationalVehicles),
      vehiclesInMaintenance: sum(items, (row) => row.vehiclesInMaintenance),
      vehiclesWithOverdueCards: sum(items, (row) => row.vehiclesWithOverdueCards),
      openCards: sum(items, (row) => row.openCards),
      cardsOpened: sum(items, (row) => row.cardsOpened),
      cardsClosed: sum(items, (row) => row.cardsClosed),
      tasksCompleted: sum(items, (row) => row.tasksCompleted),
      startedTrips: sum(items, (row) => row.startedTrips),
      completedTrips: sum(items, (row) => row.completedTrips),
      driversWithTrips: sum(items, (row) => row.driversWithTrips),
      financial,
      runningOutstandingSar: items.length > 0 ? running : null,
    };
  });
  const recorded = days.filter((day) => day.recorded);
  const latest = recorded.at(-1);
  const flow = (pick: (day: DayMonthRow) => number) => recorded.reduce((total, day) => total + pick(day), 0);
  return {
    rows: days,
    totals: {
      totalVehicles: latest?.totalVehicles ?? 0,
      operationalVehicles: latest?.operationalVehicles ?? 0,
      vehiclesInMaintenance: latest?.vehiclesInMaintenance ?? 0,
      vehiclesWithOverdueCards: latest?.vehiclesWithOverdueCards ?? 0,
      openCards: latest?.openCards ?? 0,
      cardsOpened: flow((day) => day.cardsOpened),
      cardsClosed: flow((day) => day.cardsClosed),
      tasksCompleted: flow((day) => day.tasksCompleted),
      startedTrips: flow((day) => day.startedTrips),
      completedTrips: flow((day) => day.completedTrips),
      driversWithTrips: flow((day) => day.driversWithTrips),
      financial: addFinancials(recorded.map((day) => day.financial)),
    },
  };
}
