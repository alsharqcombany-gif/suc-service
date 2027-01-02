import { test } from "node:test";
import assert from "node:assert/strict";
import { buildExcellenceBoard, dailyLevel, parseNewTaskType, parsePhotoMinimums, parseTaskEvaluation, parseTaskTypeNames, parseTaskTypeSettings, typeAvailableInBranch, riyadhDayWindow, sortTaskTypeCards, riyadhMonthWindow, type RankingTask } from "./model";

// 2026-12-09 10:00 Riyadh (07:00 UTC).
const NOW = Date.parse("2026-12-09T07:00:00Z");
const workers = [
  { id: "a", name: "أحمد" },
  { id: "b", name: "بدر" },
  { id: "c", name: "خالد" },
  { id: "d", name: "سعد" },
  { id: "e", name: "عمر" },
];
const task = (workerId: string, status: RankingTask["status"], completedAt: string | null, rating: number | null = null): RankingTask => ({ workerId, status, completedAt, rating });

test("task type evaluation: «بتقييم» or «بدون تقييم» for a known task type", () => {
  assert.deepEqual(parseTaskEvaluation({ taskType: "deep_wash", evaluated: "rated" }), { ok: true, value: { taskType: "deep_wash", evaluated: true } });
  assert.deepEqual(parseTaskEvaluation({ taskType: "deep_wash", evaluated: "unrated" }), { ok: true, value: { taskType: "deep_wash", evaluated: false } });
  for (const evaluated of ["4", "", "x", null, undefined]) assert.deepEqual(parseTaskEvaluation({ taskType: "deep_wash", evaluated }), { ok: false, error: "invalidRating" }, String(evaluated));
  assert.deepEqual(parseTaskEvaluation({ taskType: "painting", evaluated: "rated" }), { ok: false, error: "invalidTaskType" });
  const custom = "custom_0123456789abcdef0123456789abcdef";
  assert.deepEqual(parseTaskEvaluation({ taskType: custom, evaluated: "unrated" }), { ok: true, value: { taskType: custom, evaluated: false } }, "added types may be without evaluation");
});

test("new task types: a name in at least one language (trimmed, single-spaced, 2–60 characters) and «بتقييم» or not", () => {
  const names = { ar: "  تلميع   السيارة ", en: "Polishing", hi: "पॉलिशिंग", ur: "پالش" };
  const settings = { allottedMinutes: "", branchId: "" };
  assert.deepEqual(parseNewTaskType({ names, evaluated: "rated", photos: { before: "3", after: 0 }, settings }), { ok: true, value: { names: { ar: "تلميع السيارة", en: "Polishing", hi: "पॉलिशिंग", ur: "پالش" }, evaluated: true, photos: { before: 3, after: 0 }, settings: { allottedMinutes: null, branchId: null, faultAction: "continue", readings: {} } } });
  assert.deepEqual(parseNewTaskType({ names, evaluated: "", photos: { before: 0, after: 0 }, settings }), { ok: false, error: "invalidRating" }, "a new type needs the choice");
  assert.deepEqual(parseNewTaskType({ names, evaluated: "rated", photos: { before: 0, after: 0 }, settings: { allottedMinutes: "0", branchId: "" } }), { ok: false, error: "invalidTime" });
  for (const locale of ["ar", "en", "hi", "ur"]) {
    assert.equal(parseTaskTypeNames({ ...names, [locale]: "" }).ok, true, `${locale} is translated automatically`);
    assert.deepEqual(parseTaskTypeNames({ ...names, [locale]: "x" }), { ok: false, error: "invalidNames" }, locale);
    assert.deepEqual(parseTaskTypeNames({ ...names, [locale]: "x".repeat(61) }), { ok: false, error: "invalidNames" }, locale);
  }
  assert.deepEqual(parseTaskTypeNames({ en: 5, hi: " पॉलिशिंग " }), { ok: true, value: { ar: "पॉलिशिंग", en: "पॉलिशिंग", hi: "पॉलिशिंग", ur: "पॉलिशिंग" } }, "one language is enough");
  assert.deepEqual(parseTaskTypeNames({ ar: "", en: 5 }), { ok: false, error: "invalidNames" }, "none is not");
});

test("photo minimums: 0 to 20 on each side; 0 makes a side optional", () => {
  assert.deepEqual(parsePhotoMinimums({ before: "0", after: "0" }), { ok: true, value: { before: 0, after: 0 } }, "no photos");
  assert.deepEqual(parsePhotoMinimums({ before: "5", after: "0" }), { ok: true, value: { before: 5, after: 0 } }, "before only");
  assert.deepEqual(parsePhotoMinimums({ before: 0, after: 20 }), { ok: true, value: { before: 0, after: 20 } }, "after only");
  for (const bad of [{ before: "21", after: "0" }, { before: "-1", after: "0" }, { before: "2.5", after: "0" }, { before: "", after: "0" }, { before: "1" }, null]) {
    assert.deepEqual(parsePhotoMinimums(bad), { ok: false, error: "invalidPhotos" }, JSON.stringify(bad));
  }
});

test("task type cards: built-in in their usual order, then added types oldest first", () => {
  const cards = [
    { key: "custom_b", builtin: false, created: "2026-12-09T02:00:00Z" },
    { key: "other", builtin: true, created: "2026-12-09T00:00:00Z" },
    { key: "custom_a", builtin: false, created: "2026-12-09T01:00:00Z" },
    { key: "standard_wash", builtin: true, created: "2026-12-09T00:00:00Z" },
  ];
  assert.deepEqual(sortTaskTypeCards(cards, (card) => card.created).map((card) => card.key), ["standard_wash", "other", "custom_a", "custom_b"]);
});

test("windows: Riyadh day and month, including the day after midnight UTC+3", () => {
  const day = riyadhDayWindow(NOW);
  assert.equal(new Date(day.start).toISOString(), "2026-12-08T21:00:00.000Z");
  assert.equal(day.end - day.start, 86_400_000);
  const month = riyadhMonthWindow(NOW);
  assert.equal(new Date(month.start).toISOString(), "2026-11-30T21:00:00.000Z");
  assert.equal(new Date(month.end).toISOString(), "2026-12-31T21:00:00.000Z");
  // 2026-12-31 22:30 UTC is already 2027-01-01 in Riyadh.
  assert.equal(new Date(riyadhMonthWindow(Date.parse("2026-12-31T22:30:00Z")).start).toISOString(), "2026-12-31T21:00:00.000Z");
});

test("daily: most work today first, ties broken by rating, rejected work not counted, no zero ratings", () => {
  const board = buildExcellenceBoard({
    workers,
    now: NOW,
    locale: "ar",
    tasks: [
      task("a", "approved", "2026-12-09T05:00:00Z", 8),
      task("a", "pending", "2026-12-09T06:00:00Z"),
      task("b", "approved", "2026-12-09T05:00:00Z", 10),
      task("b", "approved", "2026-12-09T06:00:00Z", 10),
      task("c", "rejected", "2026-12-09T05:00:00Z"),
      task("c", "in_progress", null),
      // Yesterday in Riyadh (20:59 UTC on the 8th) does not count today.
      task("d", "approved", "2026-12-08T20:59:00Z", 10),
      task("e", "pending", "2026-12-09T04:00:00Z"),
    ],
  });
  assert.deepEqual(board.daily.map((row) => [row.worker.id, row.rank, row.completed, row.rating, row.level, row.state]), [
    ["b", 1, 2, 10, "excellent", "reviewed"],
    ["a", 2, 2, 8, "veryGood", "awaitingReview"],
    ["e", 3, 1, null, "awaitingRating", "awaitingReview"],
    ["c", null, 0, null, "noActivity", "inProgress"],
    ["d", null, 0, null, "noActivity", "notStarted"],
  ]);
});

test("daily: equal work and equal rating share a rank", () => {
  const board = buildExcellenceBoard({
    workers: workers.slice(0, 3),
    now: NOW,
    locale: "ar",
    tasks: [task("a", "pending", "2026-12-09T05:00:00Z"), task("b", "pending", "2026-12-09T05:00:00Z"), task("c", "pending", "2026-12-09T05:00:00Z"), task("c", "pending", "2026-12-09T05:30:00Z")],
  });
  assert.deepEqual(board.daily.map((row) => [row.worker.id, row.rank]), [["c", 1], ["a", 2], ["b", 2]]);
});

test("daily: rejected work alone is not counted and says so, never reviewed or not started", () => {
  const state = (...tasks: RankingTask[]) => buildExcellenceBoard({ workers: workers.slice(0, 1), now: NOW, locale: "ar", tasks }).daily[0];
  const at = "2026-12-09T05:00:00Z";
  assert.deepEqual([state(task("a", "rejected", at)).completed, state(task("a", "rejected", at)).rank, state(task("a", "rejected", at)).state], [0, null, "rejected"]);
  assert.equal(state(task("a", "rejected", at), task("a", "approved", at)).state, "reviewed");
  assert.equal(state(task("a", "rejected", at), task("a", "recorded", at)).state, "completed");
});

test("monthly top 3: equal approved work shares first place", () => {
  const board = buildExcellenceBoard({ workers, now: NOW, locale: "ar", tasks: ["a", "b"].flatMap((id) => [1, 2, 3].map((day) => task(id, "approved", `2026-12-0${day}T05:00:00Z`))) });
  assert.deepEqual(board.topMonthly.map((row) => [row.worker.id, row.rank, row.approved]), [["a", 1, 3], ["b", 1, 3]]);
});

test("unevaluated recorded tasks count as completed work without creating a rating", () => {
  const board = buildExcellenceBoard({
    workers: workers.slice(0, 1),
    now: NOW,
    locale: "en",
    tasks: [task("a", "recorded", "2026-12-09T05:00:00Z")],
  });
  assert.equal(board.daily[0]?.completed, 1);
  assert.equal(board.daily[0]?.rating, null);
  assert.equal(board.daily[0]?.state, "completed");
  assert.equal(board.daily[0]?.level, "unrated");
  assert.deepEqual(board.topMonthly, []);
});

test("monthly top 3: most approved work this month, only workers with approved work, other branches ignored", () => {
  const board = buildExcellenceBoard({
    workers,
    now: NOW,
    locale: "ar",
    tasks: [
      task("a", "approved", "2026-12-01T05:00:00Z", 3),
      task("a", "approved", "2026-12-02T05:00:00Z", 5),
      task("a", "pending", "2026-12-03T05:00:00Z"),
      task("b", "approved", "2026-12-04T05:00:00Z", 5),
      task("b", "approved", "2026-12-05T05:00:00Z"),
      task("c", "approved", "2026-12-06T05:00:00Z", 2),
      task("d", "approved", "2026-12-07T05:00:00Z", 1),
      // Last month in Riyadh.
      task("e", "approved", "2026-11-30T20:00:00Z", 5),
      task("e", "approved", "2026-11-29T20:00:00Z", 5),
      // Not a branch worker.
      task("zz", "approved", "2026-12-05T05:00:00Z", 5),
    ],
  });
  assert.deepEqual(board.topMonthly.map((row) => [row.worker.id, row.rank, row.approved, row.completed, row.rating]), [
    ["b", 1, 2, 2, 5],
    ["a", 2, 2, 3, 4],
    ["c", 3, 1, 1, 2],
  ]);
});

test("monthly top 3: empty when nothing was approved; levels follow the rating bands", () => {
  assert.deepEqual(buildExcellenceBoard({ workers, now: NOW, locale: "ar", tasks: [task("a", "pending", "2026-12-09T05:00:00Z")] }).topMonthly, []);
  assert.equal(dailyLevel(0, null), "noActivity");
  assert.equal(dailyLevel(2, null), "awaitingRating");
  assert.equal(dailyLevel(1, 9), "excellent");
  assert.equal(dailyLevel(1, 8.9), "veryGood");
  assert.equal(dailyLevel(1, 7), "veryGood");
  assert.equal(dailyLevel(1, 5), "good");
  assert.equal(dailyLevel(1, 4.9), "needsImprovement");
});

test("task type settings: allotted time 1–1440 minutes or none; branch id or all branches", () => {
  const branch = "0F8B6C2A-1D3E-4F50-9A7B-112233445566";
  assert.deepEqual(parseTaskTypeSettings({ allottedMinutes: "", branchId: "" }), { ok: true, value: { allottedMinutes: null, branchId: null, faultAction: "continue", readings: {} } }, "no target, all branches; no fault choice = continue");
  assert.deepEqual(parseTaskTypeSettings({ allottedMinutes: null, branchId: null }), { ok: true, value: { allottedMinutes: null, branchId: null, faultAction: "continue", readings: {} } });
  assert.deepEqual(parseTaskTypeSettings({ allottedMinutes: " 45 ", branchId: branch }), { ok: true, value: { allottedMinutes: 45, branchId: branch.toLowerCase(), faultAction: "continue", readings: {} } });
  assert.deepEqual(parseTaskTypeSettings({ allottedMinutes: 1440, branchId: "" }), { ok: true, value: { allottedMinutes: 1440, branchId: null, faultAction: "continue", readings: {} } });
  // What a fault report does to the type's tasks (2026-12-22).
  assert.deepEqual(parseTaskTypeSettings({ allottedMinutes: "", branchId: "", faultAction: "transfer" }), { ok: true, value: { allottedMinutes: null, branchId: null, faultAction: "transfer", readings: {} } });
  assert.deepEqual(parseTaskTypeSettings({ allottedMinutes: "", branchId: "", faultAction: "stop" }), { ok: false, error: "invalidFaultAction" });
  // Vehicle readings (2026-12-27): optional, each before, after or both.
  const rule = (readings: unknown) => { const result = parseTaskTypeSettings({ allottedMinutes: "", branchId: "", readings }); return result.ok ? result.value.readings : result.error; };
  assert.deepEqual(rule({ odometer: "both", fuel: "before", oil: "" }), { odometer: "both", fuel: "before" });
  assert.deepEqual(rule({ odometer: "none", fuel: null, tires: "both" }), {}, "not asked, and unknown readings are ignored");
  assert.equal(rule({ oil: "during" }), "invalidReadings");
  assert.equal(rule("both"), "invalidReadings");
  // Readings the Admin adds: a name, a number or a level, and when.
  const pressure = { id: "custom_0a1b2c3d", name: "  ضغط   الإطارات ", kind: "number", timing: "both" };
  assert.deepEqual(rule({ fuel: "after", custom: [pressure] }), { fuel: "after", custom: [{ ...pressure, name: "ضغط الإطارات" }] });
  assert.deepEqual(rule({ custom: [] }), {});
  for (const patch of [{ id: "odometer" }, { name: "x" }, { name: "x".repeat(61) }, { kind: "text" }, { timing: "" }]) assert.equal(rule({ custom: [{ ...pressure, ...patch }] }), "invalidReadings", JSON.stringify(patch));
  assert.equal(rule({ custom: [pressure, { ...pressure, id: "custom_ffffffff" }] }), "invalidReadings", "the same name twice");
  assert.equal(rule({ custom: Array.from({ length: 11 }, (_, index) => ({ ...pressure, id: `custom_0000000${index.toString(16)}`, name: `قراءة ${index}` })) }), "invalidReadings", "at most ten");
  for (const bad of ["0", "1441", "1.5", "-3", "abc", "99999"]) {
    assert.deepEqual(parseTaskTypeSettings({ allottedMinutes: bad, branchId: "" }), { ok: false, error: "invalidTime" }, bad);
  }
  assert.deepEqual(parseTaskTypeSettings({ allottedMinutes: {}, branchId: "" }), { ok: false, error: "invalidTime" });
  assert.deepEqual(parseTaskTypeSettings({ allottedMinutes: "", branchId: "riyadh" }), { ok: false, error: "invalidBranch" });
  assert.deepEqual(parseTaskTypeSettings({ allottedMinutes: "", branchId: 7 }), { ok: false, error: "invalidBranch" });
  assert.equal(typeAvailableInBranch(null, null), true, "all-branch types need no branch");
  assert.equal(typeAvailableInBranch(null, branch), true);
  assert.equal(typeAvailableInBranch(branch, branch), true);
  assert.equal(typeAvailableInBranch(branch, "other"), false);
  assert.equal(typeAvailableInBranch(branch, null), false, "a Worker without a branch sees only all-branch types");
});
