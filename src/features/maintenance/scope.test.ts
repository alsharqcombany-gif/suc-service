import assert from "node:assert/strict";
import { test } from "node:test";
import { ownOrSupervised, scopeConditions, withScope, type Scope } from "./scope";

const heads: Scope = { supervisorId: "me", branchId: "b1", headsBranch: true };
const given: Scope = { ...heads, headsBranch: false };

test("cards: the branch's Supervisor sees its cards and those of vehicles given to them", () => {
  assert.deepEqual(scopeConditions(heads), { equal: [["scope_vehicle.branch_id", "b1"], ["scope_vehicle.supervisor_id", "me"]], or: "scope_vehicle.not.is.null,branch_id.eq.b1" });
  assert.deepEqual(scopeConditions(given), { equal: [["scope_vehicle.branch_id", "b1"], ["scope_vehicle.supervisor_id", "me"]], or: "scope_vehicle.not.is.null" });
  assert.equal(scopeConditions("none"), null);
  assert.equal(scopeConditions("all"), "all");
});

test("trips: the person's own always, plus their vehicles', never another branch's", () => {
  assert.deepEqual(ownOrSupervised("me", heads), { equal: [["scope_vehicle.branch_id", "b1"]], or: "driver_id.eq.me,scope_vehicle.not.is.null" });
  assert.deepEqual(ownOrSupervised("me", given), { equal: [["scope_vehicle.branch_id", "b1"], ["scope_vehicle.supervisor_id", "me"]], or: "driver_id.eq.me,scope_vehicle.not.is.null" });
  assert.deepEqual(ownOrSupervised("me", "none"), { equal: [], or: "driver_id.eq.me" });
});

test("every condition reaches the read", () => {
  const seen: string[] = [];
  const read = { eq(column: string, value: string) { seen.push(`${column}=${value}`); return read; }, or(filters: string) { seen.push(filters); return read; } };
  withScope(read, ownOrSupervised("me", given));
  assert.deepEqual(seen, ["scope_vehicle.branch_id=b1", "scope_vehicle.supervisor_id=me", "driver_id.eq.me,scope_vehicle.not.is.null"]);
});
