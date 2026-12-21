import assert from "node:assert/strict";
import test from "node:test";
import { staleParts, withParts } from "./parts";

test("only the parts read before the change are read again", () => {
  const record = withParts(null, "u", 1, ["a", "b"], 100);
  assert.deepEqual(staleParts(null, ["a"], 0), ["a"]);
  assert.deepEqual(staleParts(record, ["a", "b"], 100), []);
  assert.deepEqual(staleParts(record, ["a", "b", "c"], 50), ["c"]);
  const next = withParts(record, "u", 2, ["a"], 200);
  assert.deepEqual(next, { userId: "u", value: 2, at: { a: 200, b: 100 } });
  assert.deepEqual(staleParts(next, ["a", "b"], 150), ["b"]);
});
