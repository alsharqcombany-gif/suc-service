import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_RANGE_DAYS,
  availableColumns,
  buildBranchDailyReport,
  buildEmployeeMonthRows,
  topWorkers,
  daysInRange,
  monthRange,
  parseMonthKey,
  selectableMonths,
  shiftMonth,
  summarizeBranchMonth,
  summarizeMonthDays,
  normalizeRange,
  riyadhDateKey,
  riyadhDayStart,
  sortRows,
  type ReportCard,
  type ReportInput,
  type ReportRow,
} from "./model";

const HOUR = 60 * 60_000;
/** Instant at `hour` o'clock Riyadh time on a Riyadh calendar day. */
const at = (day: string, hour = 12) => riyadhDayStart(day)! + hour * HOUR;

const A = { id: "branch-a", name: "Arar" };
const B = { id: "branch-b", name: "Dammam" };

function input(partial: Partial<ReportInput>): ReportInput {
  return {
    range: { from: "2026-12-01", to: "2026-12-03" },
    now: at("2026-12-10"),
    branches: [A, B],
    vehicles: [],
    cards: [],
    trips: [],
    tasks: [],
    includeFinancial: false,
    ...partial,
  };
}

const row = (rows: readonly ReportRow[], day: string, branch = A.id) => rows.find((candidate) => candidate.date === day && candidate.branchId === branch)!;

test("days are Asia/Riyadh calendar days", () => {
  // 2026-12-01 22:30 UTC is 2026-12-02 01:30 in Riyadh.
  assert.equal(riyadhDateKey(Date.UTC(2026, 11, 1, 22, 30)), "2026-12-02");
  assert.equal(riyadhDayStart("2026-12-02"), Date.UTC(2026, 11, 1, 21, 0));
  assert.equal(riyadhDayStart("2026-02-31"), null, "rollover dates are rejected");
  assert.equal(riyadhDayStart("2026-1-01"), null);
  assert.deepEqual(daysInRange({ from: "2026-12-30", to: "2027-01-02" }), ["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
});

test("range defaults to the last 30 days, never passes today, and is capped", () => {
  const now = at("2026-12-06", 1);
  assert.deepEqual(normalizeRange({}, now), { from: "2026-11-07", to: "2026-12-06", adjusted: false });
  assert.equal(normalizeRange({ to: "2027-01-01" }, now).to, "2026-12-06");
  assert.equal(normalizeRange({ to: "2027-01-01" }, now).adjusted, true);
  assert.deepEqual(normalizeRange({ from: "2026-12-05", to: "2026-12-01" }, now), { from: "2026-12-01", to: "2026-12-05", adjusted: true });
  const long = normalizeRange({ from: "2025-01-01", to: "2026-12-06" }, now);
  assert.equal(daysInRange(long).length, MAX_RANGE_DAYS);
  assert.equal(long.adjusted, true);
  assert.deepEqual(normalizeRange({ from: "nonsense", to: 5 }, now), { from: "2026-11-07", to: "2026-12-06", adjusted: false });
});

test("one row per day and branch", () => {
  const report = buildBranchDailyReport(input({}));
  assert.equal(report.rows.length, 6);
  assert.deepEqual(report.rows.map((candidate) => candidate.id).slice(0, 2), ["2026-12-01:branch-a", "2026-12-01:branch-b"]);
});

test("fleet state is the end-of-day snapshot from open maintenance cards", () => {
  const vehicles = [
    { id: "v1", branchId: A.id, createdAt: at("2026-11-01") },
    { id: "v2", branchId: A.id, createdAt: at("2026-11-01") },
    { id: "v3", branchId: A.id, createdAt: at("2026-12-02", 9) }, // registered on day 2
  ];
  const cards: ReportCard[] = [
    // v1: opened day 1, closed day 2 at 10:00 → in maintenance at end of day 1 only.
    { id: "c1", vehicleId: "v1", branchId: A.id, openedAt: at("2026-12-01", 8), closedAt: at("2026-12-02", 10), dueAt: at("2026-12-01", 9) },
    // v2: two open cards count as one vehicle; one is overdue from day 2.
    { id: "c2", vehicleId: "v2", branchId: A.id, openedAt: at("2026-12-01", 8), closedAt: null, dueAt: at("2026-12-02", 15) },
    { id: "c3", vehicleId: "v2", branchId: A.id, openedAt: at("2026-12-02", 8), closedAt: null, dueAt: null },
  ];
  const { rows } = buildBranchDailyReport(input({ vehicles, cards }));
  assert.deepEqual(
    [row(rows, "2026-12-01"), row(rows, "2026-12-02"), row(rows, "2026-12-03")].map((r) => [r.totalVehicles, r.vehiclesInMaintenance, r.operationalVehicles, r.vehiclesWithOverdueCards, r.openCards]),
    [[2, 2, 0, 1, 2], [3, 1, 2, 1, 2], [3, 1, 2, 1, 2]],
  );
  assert.equal(row(rows, "2026-12-01").cardsOpened, 2);
  assert.equal(row(rows, "2026-12-02").cardsClosed, 1);
  assert.equal(row(rows, "2026-12-01", B.id).totalVehicles, 0);
});

test("today's snapshot is taken now, so a card due later today is not overdue yet", () => {
  const vehicles = [{ id: "v1", branchId: A.id, createdAt: at("2026-11-01") }];
  const cards: ReportCard[] = [{ id: "c1", vehicleId: "v1", branchId: A.id, openedAt: at("2026-12-03", 8), closedAt: null, dueAt: at("2026-12-03", 18) }];
  const { rows } = buildBranchDailyReport(input({ vehicles, cards, now: at("2026-12-03", 14) }));
  assert.equal(row(rows, "2026-12-03").vehiclesInMaintenance, 1);
  assert.equal(row(rows, "2026-12-03").vehiclesWithOverdueCards, 0);
});

test("trips: completed and started per day, active drivers, branch fallback to the vehicle", () => {
  const vehicles = [{ id: "v1", branchId: B.id, createdAt: at("2026-11-01") }];
  const trips = [
    { id: "t1", driverId: "d1", branchId: A.id, vehicleId: null, startedAt: at("2026-12-01", 23), endedAt: at("2026-12-02", 1) },
    { id: "t2", driverId: "d1", branchId: A.id, vehicleId: null, startedAt: at("2026-12-02", 9), endedAt: at("2026-12-02", 11) },
    { id: "t3", driverId: "d2", branchId: A.id, vehicleId: null, startedAt: at("2026-12-02", 9), endedAt: null },
    { id: "t4", driverId: "d3", branchId: null, vehicleId: "v1", startedAt: at("2026-12-03", 9), endedAt: at("2026-12-03", 10) },
    { id: "t5", driverId: "d4", branchId: null, vehicleId: null, startedAt: at("2026-12-03", 9), endedAt: at("2026-12-03", 10) },
  ];
  const report = buildBranchDailyReport(input({ vehicles, trips }));
  const day1 = row(report.rows, "2026-12-01");
  const day2 = row(report.rows, "2026-12-02");
  assert.deepEqual([day1.startedTrips, day1.completedTrips, day1.driversWithTrips], [1, 0, 1]);
  assert.deepEqual([day2.startedTrips, day2.completedTrips, day2.driversWithTrips], [2, 2, 2], "d1 counted once; d2 is still on a trip");
  assert.equal(row(report.rows, "2026-12-03").driversWithTrips, 1, "d2's unfinished trip is still in progress");
  assert.equal(row(report.rows, "2026-12-03", B.id).completedTrips, 1, "attributed through the vehicle's branch");
  assert.equal(report.unattributedTrips, 1);
  assert.equal(report.totals.completedTrips, 3);
});

test("tasks completed per day by the card's branch", () => {
  const tasks = [
    { branchId: A.id, completedAt: at("2026-12-01", 0) },
    { branchId: A.id, completedAt: at("2026-12-01", 23) },
    { branchId: B.id, completedAt: at("2026-12-02") },
  ];
  const report = buildBranchDailyReport(input({ tasks }));
  assert.equal(row(report.rows, "2026-12-01").tasksCompleted, 2);
  assert.equal(row(report.rows, "2026-12-02", B.id).tasksCompleted, 1);
  assert.equal(report.totals.tasksCompleted, 3);
});

test("financials are per cohort of cards opened that day, and omitted without permission", () => {
  const vehicles = [{ id: "v1", branchId: A.id, createdAt: at("2026-11-01") }];
  const cards: ReportCard[] = [
    { id: "c1", vehicleId: "v1", branchId: A.id, openedAt: at("2026-12-01"), closedAt: null, dueAt: null, estimatedCostSar: 1000.5, paidSar: 400 },
    { id: "c2", vehicleId: "v1", branchId: A.id, openedAt: at("2026-12-01"), closedAt: null, dueAt: null, estimatedCostSar: null, paidSar: 50 },
    { id: "c3", vehicleId: "v1", branchId: A.id, openedAt: at("2026-11-20"), closedAt: null, dueAt: null, estimatedCostSar: 900, paidSar: 0 },
  ];
  const withMoney = buildBranchDailyReport(input({ vehicles, cards, includeFinancial: true }));
  assert.deepEqual(row(withMoney.rows, "2026-12-01").financial, { estimatedCostSar: 1000.5, paidToDateSar: 450, outstandingSar: 600.5, cardsWithoutEstimate: 1 });
  assert.deepEqual(row(withMoney.rows, "2026-12-02").financial, { estimatedCostSar: null, paidToDateSar: 0, outstandingSar: null, cardsWithoutEstimate: 0 });
  assert.deepEqual(withMoney.totals.financial, { estimatedCostSar: 1000.5, paidToDateSar: 450, outstandingSar: 600.5, cardsWithoutEstimate: 1 }, "card opened before the range is excluded");

  const withoutMoney = buildBranchDailyReport(input({ vehicles, cards, includeFinancial: false }));
  assert.ok(withoutMoney.rows.every((candidate) => candidate.financial === null));
  assert.equal(withoutMoney.totals.financial, null);
});

test("driver and worker columns appear only in their focus; financial only with permission", () => {
  const ids = (focus: "general" | "drivers" | "workers", money: boolean) => availableColumns(focus, money).map((column) => column.id);
  assert.ok(!ids("general", false).some((id) => ["driversWithTrips", "tasksCompleted", "estimatedCostSar"].includes(id)));
  assert.ok(ids("drivers", false).includes("driversWithTrips") && !ids("drivers", false).includes("tasksCompleted"));
  assert.ok(ids("workers", false).includes("tasksCompleted") && !ids("workers", false).includes("driversWithTrips"));
  assert.ok(ids("general", true).includes("outstandingSar"));
});

test("sorting: dates chronologically, numbers numerically, missing values last", () => {
  const vehicles = [
    { id: "v1", branchId: A.id, createdAt: at("2026-11-01") },
    { id: "v2", branchId: B.id, createdAt: at("2026-11-01") },
    { id: "v3", branchId: B.id, createdAt: at("2026-11-01") },
  ];
  const cards: ReportCard[] = [
    { id: "c1", vehicleId: "v2", branchId: B.id, openedAt: at("2026-12-01"), closedAt: null, dueAt: null, estimatedCostSar: 90, paidSar: 0 },
    { id: "c2", vehicleId: "v1", branchId: A.id, openedAt: at("2026-12-01"), closedAt: null, dueAt: null, estimatedCostSar: 1000, paidSar: 0 },
  ];
  const { rows } = buildBranchDailyReport(input({ vehicles, cards, includeFinancial: true }));

  assert.deepEqual(sortRows(rows, { column: "date", direction: "desc" }, "en").map((r) => r.date).slice(0, 2), ["2026-12-03", "2026-12-03"]);
  assert.equal(sortRows(rows, { column: "date", direction: "asc" }, "en")[0].date, "2026-12-01");
  assert.deepEqual(sortRows(rows, { column: "totalVehicles", direction: "desc" }, "en").slice(0, 3).map((r) => r.branchId), [B.id, B.id, B.id]);
  const byCost = sortRows(rows, { column: "estimatedCostSar", direction: "desc" }, "en");
  assert.deepEqual(byCost.slice(0, 2).map((r) => r.financial?.estimatedCostSar), [1000, 90], "1000 sorts above 90 (numeric, not text)");
  assert.ok(byCost.slice(2).every((r) => r.financial?.estimatedCostSar === null), "missing values last");
  const ascending = sortRows(rows, { column: "estimatedCostSar", direction: "asc" }, "en");
  assert.equal(ascending[0].financial?.estimatedCostSar, 90);
  assert.equal(ascending.at(-1)?.financial?.estimatedCostSar, null, "missing values last in both directions");
});

test("months: parsed against today, shifted across years, and the current month ends today", () => {
  const now = at("2026-12-10");
  assert.equal(parseMonthKey("2026-11", now), "2026-11");
  assert.equal(parseMonthKey("2027-01", now), "2026-12", "future months fall back to the current month");
  assert.equal(parseMonthKey("2026-13", now), "2026-12");
  assert.equal(parseMonthKey("nope", now), "2026-12");
  assert.equal(parseMonthKey("2020-05", now), "2026-01", "clamped to the earliest month");
  assert.equal(shiftMonth("2026-01", -1), "2025-12");
  assert.equal(shiftMonth("2026-12", 1), "2027-01");
  assert.deepEqual(monthRange("2026-12", now), { from: "2026-12-01", to: "2026-12-10" });
  assert.deepEqual(monthRange("2026-02", now), { from: "2026-02-01", to: "2026-02-28" });
  assert.deepEqual(selectableMonths(now).slice(0, 2), ["2026-12", "2026-11"]);
  assert.equal(selectableMonths(now).at(-1), "2026-01");
});

test("monthly employees: trips, cards, tasks and work per person; open trips count until now", () => {
  const now = at("2026-12-10", 12);
  const employees = [
    { id: "s1", name: "Sami", role: "supervisor" as const, branchId: A.id },
    { id: "w1", name: "Ali", role: "worker" as const, branchId: A.id },
    { id: "w2", name: "Badr", role: "worker" as const, branchId: null },
  ];
  const rows = buildEmployeeMonthRows({
    range: { from: "2026-12-01", to: "2026-12-10" },
    now,
    locale: "en",
    employees,
    branches: [A, B],
    trips: [
      { id: "t1", driverId: "s1", branchId: A.id, vehicleId: null, startedAt: at("2026-11-30", 22), endedAt: at("2026-12-01", 2) },
      { id: "t2", driverId: "s1", branchId: A.id, vehicleId: null, startedAt: at("2026-12-10", 10), endedAt: null },
    ],
    cards: [
      { id: "c1", vehicleId: "v1", branchId: A.id, openedAt: at("2026-12-02"), closedAt: at("2026-12-05"), dueAt: null, openedBy: "s1", closedBy: "s1" },
      { id: "c2", vehicleId: "v1", branchId: A.id, openedAt: at("2026-11-20"), closedAt: null, dueAt: null, openedBy: "s1", closedBy: null },
    ],
    tasks: [{ branchId: A.id, completedAt: at("2026-12-03"), completedBy: "w1" }],
    workerTasks: [
      { workerId: "w1", status: "approved", rating: 4 },
      { workerId: "w1", status: "approved", rating: 5 },
      { workerId: "w1", status: "rejected", rating: null },
      { workerId: "w2", status: "pending", rating: null },
    ],
    assigned: [{ branchId: A.id, completedBy: "w1", completedAt: at("2026-12-04") }],
  });
  assert.deepEqual(rows.map((row) => row.id), ["s1", "w1", "w2"], "by branch (none last), then role, then name");
  const [sami, ali, badr] = rows;
  assert.equal(sami.tripsStarted, 1, "t1 started last month");
  assert.equal(sami.tripsCompleted, 1);
  assert.equal(sami.tripHours, 4, "2 h inside the month for t1 plus 2 h so far for open t2");
  assert.equal(sami.cardsOpened, 1, "c2 was opened last month");
  assert.equal(sami.cardsClosed, 1);
  assert.equal(ali.maintenanceTasks, 1);
  assert.deepEqual([ali.workFinished, ali.workApproved, ali.workRejected, ali.rating, ali.assignedCompleted], [2, 2, 1, 4.5, 1]);
  assert.equal(badr.branchName, null);
  assert.equal(badr.rating, null, "no rating is not zero");
  assert.deepEqual(topWorkers(rows, 5, "en").map((row) => row.id), ["w1"], "only Workers with approved tasks");
});

test("monthly branch summary: every figure per branch, staff by account branch, totals count people once", () => {
  const vehicles = [{ id: "v1", branchId: A.id, createdAt: at("2026-11-01") }, { id: "v2", branchId: A.id, createdAt: at("2026-12-02") }];
  const cards: ReportCard[] = [
    { id: "c1", vehicleId: "v1", branchId: A.id, openedAt: at("2026-12-01"), closedAt: null, dueAt: at("2026-12-02"), estimatedCostSar: 100, paidSar: 40 },
    { id: "c2", vehicleId: "v2", branchId: A.id, openedAt: at("2026-12-03"), closedAt: null, dueAt: null, estimatedCostSar: null, paidSar: 5 },
  ];
  const trips = [
    { id: "t1", driverId: "d1", branchId: A.id, vehicleId: null, startedAt: at("2026-12-01", 8), endedAt: at("2026-12-01", 9) },
    { id: "t2", driverId: "d1", branchId: B.id, vehicleId: null, startedAt: at("2026-12-02", 8), endedAt: at("2026-12-03", 9) },
  ];
  const tasks = [{ branchId: A.id, completedAt: at("2026-12-01") }, { branchId: A.id, completedAt: at("2026-12-03") }];
  const report = buildBranchDailyReport(input({ vehicles, cards, trips, tasks, includeFinancial: true }));
  const staffRow = (id: string, branchId: string | null, finished: number, approved: number) => ({
    id, name: id, role: "worker" as const, branchId, branchName: null, tripsStarted: 0, tripsCompleted: 0, tripHours: 0, cardsOpened: 0, cardsClosed: 0,
    maintenanceTasks: 0, workFinished: finished, workApproved: approved, workPending: 0, workRejected: 0, rating: null, assignedCompleted: 0,
  });
  const { rows, totals } = summarizeBranchMonth({
    report,
    includeFinancial: true,
    employees: [staffRow("w1", A.id, 3, 2), staffRow("w2", A.id, 1, 1), staffRow("w3", null, 9, 9)],
    assigned: [{ branchId: B.id, completedBy: null, completedAt: at("2026-12-02") }],
  });
  const a = rows.find((row) => row.branchId === A.id)!;
  const b = rows.find((row) => row.branchId === B.id)!;
  assert.deepEqual(
    [a.totalVehicles, a.operationalVehicles, a.vehiclesInMaintenance, a.vehiclesWithOverdueCards, a.openCards, a.cardsOpened, a.cardsClosed, a.tasksCompleted],
    [2, 0, 2, 1, 2, 2, 0, 2],
  );
  assert.deepEqual([a.tripsStarted, a.completedTrips, a.peopleWithTrips, b.completedTrips, b.peopleWithTrips], [1, 1, 1, 1, 1]);
  assert.deepEqual([a.employees, a.workFinished, a.workApproved, b.employees, b.assignedCompleted], [2, 4, 3, 0, 1]);
  assert.deepEqual(a.financial, { estimatedCostSar: 100, paidToDateSar: 45, outstandingSar: 60, cardsWithoutEstimate: 1 });
  assert.equal(b.financial?.estimatedCostSar, null);
  assert.equal(totals.peopleWithTrips, 1, "the same driver in two branches is one person");
  assert.equal(totals.employees, 2, "employees without a branch are not in any branch row");
  assert.deepEqual(totals.financial, report.totals.financial, "branch totals equal the report's own totals");
  assert.equal(summarizeBranchMonth({ report, includeFinancial: false, employees: [], assigned: [] }).totals.financial, null, "no money without permission");
});

test("month days: every day in order, branches added together, running remaining balance", () => {
  const vehicles = [{ id: "v1", branchId: A.id, createdAt: at("2026-11-01") }, { id: "v2", branchId: B.id, createdAt: at("2026-11-01") }];
  const cards: ReportCard[] = [
    { id: "c1", vehicleId: "v1", branchId: A.id, openedAt: at("2026-12-01"), closedAt: null, dueAt: null, estimatedCostSar: 100, paidSar: 40 },
    { id: "c2", vehicleId: "v2", branchId: B.id, openedAt: at("2026-12-01"), closedAt: null, dueAt: null, estimatedCostSar: 50, paidSar: 0 },
    { id: "c3", vehicleId: "v2", branchId: B.id, openedAt: at("2026-12-03"), closedAt: null, dueAt: null, estimatedCostSar: 30, paidSar: 10 },
  ];
  const trips = [
    { id: "t1", driverId: "d1", branchId: A.id, vehicleId: null, startedAt: at("2026-12-02", 8), endedAt: at("2026-12-02", 9) },
    { id: "t2", driverId: "d2", branchId: B.id, vehicleId: null, startedAt: at("2026-12-02", 8), endedAt: at("2026-12-02", 10) },
  ];
  const report = buildBranchDailyReport(input({ vehicles, cards, trips, includeFinancial: true }));
  const { rows, totals } = summarizeMonthDays(report.rows, "2026-12");

  assert.equal(rows.length, 31, "the whole month, including days not reached yet");
  assert.deepEqual(rows.map((day) => day.date).slice(0, 3), ["2026-12-01", "2026-12-02", "2026-12-03"]);
  assert.deepEqual(rows.map((day) => day.recorded).slice(2, 5), [true, false, false], "days after the report range are upcoming");
  assert.equal(rows[0].totalVehicles, 2, "both branches added together");
  assert.equal(rows[1].completedTrips, 2);
  assert.deepEqual(rows[0].financial, { estimatedCostSar: 150, paidToDateSar: 40, outstandingSar: 110, cardsWithoutEstimate: 0 });
  assert.deepEqual(rows.slice(0, 4).map((day) => day.runningOutstandingSar), [110, 110, 130, null]);
  assert.equal(totals.completedTrips, 2);
  assert.equal(totals.cardsOpened, 3);
  assert.equal(totals.openCards, 3, "fleet totals come from the last recorded day");
  assert.equal(totals.financial?.outstandingSar, 130);
});
