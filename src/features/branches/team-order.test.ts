import { test } from "node:test";
import assert from "node:assert/strict";
import { orderTeam, orderVehicles } from "./team-order";

const person = (id: string, role: "supervisor" | "worker" | "driver" | null, working: boolean | null, extra = {}) =>
  ({ id, name: id, role, branchSupervisor: false, vehicles: 0, availability: working === null ? null : { working }, ...extra });
const ids = (list: readonly { id: string }[]) => list.map((item) => item.id);

const team = [
  person("driver", "driver", true),
  person("off-high", "worker", false),
  person("off-unrated", "worker", null),
  person("on-low", "worker", true),
  person("on-high", "worker", true),
  person("other", null, true),
  person("boss", "supervisor", false, { branchSupervisor: true }),
];
const ratings = { "off-high": { average: 9 }, "on-low": { average: 5 }, "on-high": { average: 5.7 } };

test("on shift first, then the highest rating, within each role", () => {
  assert.deepEqual(ids(orderTeam(team, ratings)), ["boss", "on-high", "on-low", "off-high", "off-unrated", "driver", "other"]);
});

test("the role filter keeps one role, in the same order", () => {
  assert.deepEqual(ids(orderTeam(team, ratings, "worker")), ["on-high", "on-low", "off-high", "off-unrated"]);
  assert.equal(team[0].id, "driver");
});

test("vehicles: latest update first, filtered by status", () => {
  const vehicles = [
    { plate: "1", status: "operational", updatedAt: "2026-12-15T10:00:00+00:00" },
    { plate: "3", status: "in_maintenance", updatedAt: "2026-12-20T10:00:00.5+00:00" },
    { plate: "2", status: "operational", updatedAt: "2026-12-20T10:00:00+00:00" },
  ];
  assert.deepEqual(orderVehicles(vehicles).map((v) => v.plate), ["3", "2", "1"]);
  assert.deepEqual(orderVehicles(vehicles, "operational").map((v) => v.plate), ["2", "1"]);
});
