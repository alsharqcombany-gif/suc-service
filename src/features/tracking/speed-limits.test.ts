import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_SPEED_LIMITS, speedVerdict } from "./speed-limits";

test("speed verdict: tolerance and critical overspeed", () => {
  assert.equal(speedVerdict(110, 100, 10, 30), "ok");
  assert.equal(speedVerdict(111, 100, 10, 30), "over");
  assert.equal(speedVerdict(131, 100, 10, 30), "critical");
  assert.equal(speedVerdict(null, 100, 10, 30), "unknown");
  assert.equal(speedVerdict(80, null, 10, 30), "unknown");
});

test("no provider: limits are unknown", () => {
  assert.equal(NO_SPEED_LIMITS.limitKmh({ lat: 24.7, lng: 46.7 }), null);
});
