import { test } from "node:test";
import assert from "node:assert/strict";
import { buildExcellenceBoard, dailyLevel, parseNewTaskType, parsePhotoMinimums, parseTaskRating, parseTaskTypeNames, riyadhDayWindow, sortTaskTypeCards, riyadhMonthWindow, type RankingTask } from "./model";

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

test("ratings: one whole number from 1 to 5 for a known task type", () => {
  assert.deepEqual(parseTaskRating({ taskType: "deep_wash", rating: "4" }), { ok: true, value: { taskType: "deep_wash", rating: 4 } });
  assert.deepEqual(parseTaskRating({ taskType: "deep_wash", rating: 5 }), { ok: true, value: { taskType: "deep_wash", rating: 5 } });
  for (const rating of ["0", "6", "4.5", "", "x", "10", undefined]) assert.deepEqual(parseTaskRating({ taskType: "deep_wash", rating }), { ok: false, error: "invalidRating" }, rating);
  assert.deepEqual(parseTaskRating({ taskType: "painting", rating: "3" }), { ok: false, error: "invalidTaskType" });
  assert.deepEqual(parseTaskRating({ taskType: "deep_wash", rating: null }), { ok: true, value: { taskType: "deep_wash", rating: null } }, "null clears a rating");
  const custom = "custom_0123456789abcdef0123456789abcdef";
  assert.deepEqual(parseTaskRating({ taskType: custom, rating: "2" }), { ok: true, value: { taskType: custom, rating: 2 } });
});

test("new task types: four names (trimmed, single-spaced, 2–60 characters) and a rating", () => {
  const names = { ar: "  تلميع   السيارة ", en: "Polishing", hi: "पॉलिशिंग", ur: "پالش" };
  assert.deepEqual(parseNewTaskType({ names, rating: "4", photos: { before: "3", after: 0 } }), { ok: true, value: { names: { ar: "تلميع السيارة", en: "Polishing", hi: "पॉलिशिंग", ur: "پالش" }, rating: 4, photos: { before: 3, after: 0 } } });
  assert.deepEqual(parseNewTaskType({ names, rating: "", photos: { before: 0, after: 0 } }), { ok: false, error: "invalidRating" }, "a new type needs a rating");
  for (const locale of ["ar", "en", "hi", "ur"]) {
    assert.deepEqual(parseTaskTypeNames({ ...names, [locale]: "" }), { ok: false, error: "invalidNames" }, locale);
    assert.deepEqual(parseTaskTypeNames({ ...names, [locale]: "x" }), { ok: false, error: "invalidNames" }, locale);
    assert.deepEqual(parseTaskTypeNames({ ...names, [locale]: "x".repeat(61) }), { ok: false, error: "invalidNames" }, locale);
  }
  assert.deepEqual(parseTaskTypeNames({ ...names, en: 5 }), { ok: false, error: "invalidNames" });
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
      task("a", "approved", "2026-12-09T05:00:00Z", 4),
      task("a", "pending", "2026-12-09T06:00:00Z"),
      task("b", "approved", "2026-12-09T05:00:00Z", 5),
      task("b", "approved", "2026-12-09T06:00:00Z", 5),
      task("c", "rejected", "2026-12-09T05:00:00Z"),
      task("c", "in_progress", null),
      // Yesterday in Riyadh (20:59 UTC on the 8th) does not count today.
      task("d", "approved", "2026-12-08T20:59:00Z", 5),
      task("e", "pending", "2026-12-09T04:00:00Z"),
    ],
  });
  assert.deepEqual(board.daily.map((row) => [row.worker.id, row.rank, row.completed, row.rating, row.level, row.state]), [
    ["b", 1, 2, 5, "excellent", "reviewed"],
    ["a", 2, 2, 4, "veryGood", "awaitingReview"],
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
  assert.equal(dailyLevel(1, 4.5), "excellent");
  assert.equal(dailyLevel(1, 3.5), "veryGood");
  assert.equal(dailyLevel(1, 2.5), "good");
  assert.equal(dailyLevel(1, 2.4), "needsImprovement");
});
