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
export type ReportTask = Readonly<{ branchId: string; completedAt: number }>;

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
}>;

function money(value: number): number {
  return Math.round(value * 100) / 100;
}

function sumFinancials(cards: readonly ReportCard[]): ReportFinancials {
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

  const latestRows = rows.filter((row) => row.date === range.to);
  const sum = (pick: (row: ReportRow) => number, source: readonly ReportRow[] = rows) => source.reduce((total, row) => total + pick(row), 0);
  const branchIds = new Set(branches.map((branch) => branch.id));
  const rangeStart = riyadhDayStart(range.from)!;
  const rangeEnd = riyadhDayStart(range.to)! + DAY_MS;

  return {
    range: { from: range.from, to: range.to },
    rows,
    unattributedTrips,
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
