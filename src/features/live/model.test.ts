import assert from "node:assert/strict";
import test from "node:test";
import { concerns, livePageAreas, liveTopics, parseLiveSignal, SeenSignals } from "./model";

const id = "AAAAAAAA-0000-4000-8000-00000000000A";
const branch = "BBBBBBBB-0000-4000-8000-00000000000B";
const own = `live:user:${id.toLowerCase()}`;
const topics = (role: Parameters<typeof liveTopics>[0]["role"], branchId: string | null = null, viewed = false) => liveTopics({ id, role, branchId, viewed });

test("each role hears itself, its role when it sees every branch, or its own branch", () => {
  assert.deepEqual(topics("admin"), [own, "live:role:admin"]);
  assert.deepEqual(topics("followup"), [own, "live:role:followup"]);
  assert.deepEqual(topics("applications"), [own, "live:role:applications"]);
  assert.deepEqual(topics("developer"), [own, "live:role:developer", "live:role:admin", "live:role:followup", "live:role:applications"]);
  assert.deepEqual(topics("supervisor", branch), [own, `live:branch:${branch.toLowerCase()}`]);
  assert.deepEqual(topics("supervisor"), [own], "no branch: nothing about any branch");
  for (const role of ["worker", "driver", "carwash"] as const) assert.deepEqual(topics(role, branch), [own]);
  assert.deepEqual(topics(null), []);
});

test("a viewed account's own channel is never joined", () => {
  assert.deepEqual(topics("worker", branch, true), ["live:role:admin"]);
});

test("a signal is read strictly; unknown ones are dropped", () => {
  for (const bad of [null, undefined, "fleet", {}, { area: "other" }, { area: 1 }]) assert.equal(parseLiveSignal(own, bad), null);
  assert.deepEqual(parseLiveSignal("live:role:admin", { area: "fleet", id: "1", branch, refs: ["v", 3] }), { area: "fleet", id: "1", wide: true, branch, refs: ["v"], chat: null });
  const chat = parseLiveSignal(own, { area: "messages", id: "2", event: "new", by: "x", with: "y", message: "m" });
  assert.deepEqual(chat?.chat, { event: "new", by: "x", contact: "y", group: false, message: "m", at: null });
  // Groups (2026-12-22): the group stands in for the contact; an edit or delete has no `by`.
  assert.deepEqual(parseLiveSignal(own, { area: "messages", event: "new", by: "x", group: "g", message: "m" })?.chat, { event: "new", by: "x", contact: "g", group: true, message: "m", at: null });
  assert.deepEqual(parseLiveSignal(own, { area: "messages", event: "changed", with: "y", message: "m" })?.chat, { event: "changed", by: null, contact: "y", group: false, message: "m", at: null });
  assert.equal(parseLiveSignal(own, { area: "messages", event: "members", group: "g" })?.chat, null, "membership: a general refresh");
  assert.equal(chat?.wide, false);
  assert.equal(parseLiveSignal(own, { area: "messages", event: "typing", by: "x", with: "y" })?.chat, null);
});

test("a page about one record ignores the others", () => {
  const signal = parseLiveSignal("live:role:admin", { area: "fleet", id: "1", branch: "b1", refs: ["v1", "c1"] })!;
  assert.equal(concerns(signal, []), true, "a list shows everything");
  assert.equal(concerns(signal, ["v1"]), true);
  assert.equal(concerns(signal, ["b1"]), true, "the branch's page");
  assert.equal(concerns(signal, ["v2"]), false);
  assert.equal(concerns({ ...signal, refs: null, branch: null }, ["v2"]), true, "not named: may be this one");
});

test("the same signal is handled once", () => {
  const seen = new SeenSignals(2);
  const signal = (key: string | null) => parseLiveSignal(own, { area: "work", id: key })!;
  assert.equal(seen.isNew(signal("a")), true);
  assert.equal(seen.isNew(signal("a")), false);
  assert.equal(seen.isNew(signal(null)), true);
  assert.equal(seen.isNew(signal(null)), true, "without an id it cannot be recognised");
  seen.isNew(signal("b"));
  seen.isNew(signal("c"));
  assert.equal(seen.isNew(signal("a")), true, "only the last ones are remembered");
});

test("pages only follow the areas they show", () => {
  assert.ok(livePageAreas("admin", "dashboard").includes("fleet"));
  assert.deepEqual(livePageAreas("admin", "communications"), [], "the chat reads its own changes");
  assert.deepEqual(livePageAreas("followup", "vault"), []);
  assert.deepEqual(livePageAreas("worker", null), []);
  assert.ok(!livePageAreas("supervisor", "dashboard").includes("vault"));
  // Whoever decides requests to pause a task must see them arrive on an open page.
  for (const role of ["admin", "followup"] as const) assert.ok(livePageAreas(role, "dashboard").includes("holds"), role);
});
