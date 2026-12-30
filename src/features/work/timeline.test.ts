import assert from "node:assert/strict";
import { test } from "node:test";
import type { MyTrip } from "../trips/model";
import { groupByDay, type WorkReport } from "./model";
import { tripTime, workTimeline } from "./timeline";

const NOW = "2026-12-30T12:00:00Z";
const task = (id: string, completedAt: string) => ({ id, completedAt, startedAt: completedAt, createdAt: completedAt }) as WorkReport;
const trip = (id: string, startedAt: string, endedAt: string | null = startedAt) => ({ id, startedAt, endedAt }) as MyTrip;
const shown = (list: ReturnType<typeof workTimeline>) => groupByDay(list.entries, Date.parse(NOW), (entry) => entry.at).map((day) => [day.when, day.items.map((item) => item.id)]);

test("tasks and trips are one list by day, newest first", () => {
  const list = workTimeline(
    { items: [task("w1", "2026-12-30T10:00:00Z"), task("w2", "2026-12-29T08:00:00Z")], hasMore: false },
    { items: [trip("t1", "2026-12-30T09:00:00Z"), trip("t2", "2026-12-29T09:00:00Z")], hasMore: false }, NOW);
  assert.deepEqual(shown(list), [["today", ["w1", "t1"]], ["yesterday", ["t2", "w2"]]]);
  assert.equal(list.next, null);
});

test("nothing older is shown before what comes between is read, and the list that holds it back is read next", () => {
  const work = { items: [task("w1", "2026-12-30T10:00:00Z"), task("w2", "2026-12-29T08:00:00Z")], hasMore: true };
  const trips = { items: [trip("t1", "2026-12-30T09:00:00Z"), trip("t2", "2026-12-20T09:00:00Z")], hasMore: false };
  const first = workTimeline(work, trips, NOW);
  assert.deepEqual(first.entries.map((entry) => entry.id).sort(), ["t1", "w1", "w2"]);
  assert.equal(first.next, "work");
  const second = workTimeline({ items: [...work.items, task("w3", "2026-12-25T08:00:00Z")], hasMore: false }, trips, NOW);
  assert.deepEqual(second.entries.map((entry) => entry.id).sort(), ["t1", "t2", "w1", "w2", "w3"]);
  assert.equal(second.next, null);
  assert.equal(workTimeline({ ...work, hasMore: true }, { items: [trip("t1", "2026-12-30T09:00:00Z")], hasMore: true }, NOW).next, "trip");
});

test("an open trip and the record a link names are always shown", () => {
  const work = { items: [task("w1", "2026-12-30T11:00:00Z")], hasMore: true };
  const trips = { items: [trip("open", "2026-12-30T08:00:00Z", null), trip("named", "2026-12-01T08:00:00Z"), trip("old", "2026-12-01T07:00:00Z")], hasMore: false };
  assert.deepEqual(workTimeline(work, trips, NOW, ["named", null]).entries.map((entry) => entry.id).sort(), ["named", "open", "w1"]);
});

test("no tasks or no trips: the other list alone; a trip counts at its end, else its start", () => {
  const none = { items: [], hasMore: false };
  assert.deepEqual(workTimeline(none, none, NOW), { entries: [], next: null });
  assert.equal(workTimeline({ items: [task("w", NOW)], hasMore: true }, none, NOW).next, "work");
  assert.equal(tripTime(trip("t", "2026-12-30T08:00:00Z", "2026-12-30T09:00:00Z"), NOW), "2026-12-30T09:00:00Z");
  assert.equal(tripTime(trip("t", "2026-12-30T08:00:00Z", null), NOW), "2026-12-30T08:00:00Z");
});
