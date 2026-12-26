import { test } from "node:test";
import assert from "node:assert/strict";
import { BEST_QUALITY, cameraErrorState, countPresence, feedStatus, isSendingPage, LIVE_CAMERA, liveCameraTopic, nextFrameDue, nextFrameQuality, parseLiveFrame } from "./model";

test("topic is per user", () => {
  assert.equal(liveCameraTopic("8a1f0c2e-0000-4000-8000-000000000001"), "live-camera:8a1f0c2e-0000-4000-8000-000000000001");
});

test("counts presences by role", () => {
  const state = { a: [{ role: "viewer" }, { role: "viewer" }], b: [{ role: "publisher" }], c: [null, "x", { role: "other" }] };
  assert.equal(countPresence(state, "viewer"), 2);
  assert.equal(countPresence(state, "publisher"), 1);
  assert.equal(countPresence({}, "viewer"), 0);
});

test("of two pages on the same trip only the one opened last sends", () => {
  const state = { old: [{ role: "publisher", since: 100 }], new: [{ role: "publisher", since: 200 }], admin: [{ role: "viewer" }], before: [{ role: "publisher" }] };
  assert.equal(isSendingPage(state, "new", 200), true);
  assert.equal(isSendingPage(state, "old", 100), false);
  assert.equal(isSendingPage({ old: state.old, admin: state.admin }, "old", 100), true, "goes on when the other leaves");
  assert.equal(isSendingPage({ a: [{ role: "publisher", since: 5 }], b: [{ role: "publisher", since: 5 }] }, "a", 5), false);
  assert.equal(isSendingPage({ a: [{ role: "publisher", since: 5 }], b: [{ role: "publisher", since: 5 }] }, "b", 5), true, "a tie has one winner");
  assert.equal(isSendingPage({}, "new", 200), true);
});

test("accepts only bounded JPEG data URLs", () => {
  const image = "data:image/jpeg;base64,AAAA";
  assert.deepEqual(parseLiveFrame({ image, at: 1 }), { image, at: 1 });
  assert.equal(parseLiveFrame({ image: "data:image/svg+xml;base64,AAAA", at: 1 }), null);
  assert.equal(parseLiveFrame({ image: "javascript:alert(1)", at: 1 }), null);
  assert.equal(parseLiveFrame({ image, at: Number.NaN }), null);
  assert.equal(parseLiveFrame({ image: image + "A".repeat(LIVE_CAMERA.maxFrameChars), at: 1 }), null);
  assert.equal(parseLiveFrame(null), null);
});

test("feed status", () => {
  const base = { subscribed: true, failed: false, publishers: 1, lastFrameAt: 1_000, now: 2_000 };
  assert.equal(feedStatus(base), "live");
  assert.equal(feedStatus({ ...base, now: 1_000 + LIVE_CAMERA.staleAfterMs + 1 }), "stale");
  assert.equal(feedStatus({ ...base, lastFrameAt: null }), "waiting");
  assert.equal(feedStatus({ ...base, publishers: 0 }), "offline");
  assert.equal(feedStatus({ ...base, subscribed: false }), "connecting");
  assert.equal(feedStatus({ ...base, failed: true }), "error");
});

test("maps camera errors to states", () => {
  const err = (name: string) => ({ name });
  assert.equal(cameraErrorState(err("NotAllowedError")), "denied");
  assert.equal(cameraErrorState(err("NotFoundError")), "unavailable");
  assert.equal(cameraErrorState(err("OverconstrainedError")), "unavailable");
  assert.equal(cameraErrorState(err("NotReadableError")), "in_use");
  assert.equal(cameraErrorState(err("AbortError")), "in_use");
  assert.equal(cameraErrorState(err("SecurityError")), "unsupported");
  assert.equal(cameraErrorState(new TypeError("x")), "unsupported");
  assert.equal(cameraErrorState(null), "unavailable");
});

test("a frame a second, and stale only after several missed frames", () => {
  assert.equal(LIVE_CAMERA.frameIntervalMs, 1_000);
  assert.ok(LIVE_CAMERA.staleAfterMs > LIVE_CAMERA.sendTimeoutMs, "one lost frame does not show the feed as delayed");
});

test("quality drops on a slow or lost frame and returns after a run of fast ones", () => {
  const fast = { ok: true, tookMs: 80 };
  const slow = { ok: true, tookMs: LIVE_CAMERA.slowSendMs + 1 };
  assert.deepEqual(nextFrameQuality(BEST_QUALITY, fast), BEST_QUALITY);
  let quality = nextFrameQuality(BEST_QUALITY, slow);
  assert.deepEqual(quality, { index: 1, fast: 0 });
  const lowest = LIVE_CAMERA.levels.length - 1;
  quality = nextFrameQuality(quality, { ok: false, tookMs: 0 });
  for (let sent = 0; sent < lowest; sent += 1) quality = nextFrameQuality(quality, slow);
  assert.deepEqual(quality, { index: lowest, fast: 0 }, "never past the lowest");
  for (let sent = 1; sent < LIVE_CAMERA.fastSendsToRecover; sent += 1) quality = nextFrameQuality(quality, fast);
  assert.equal(quality.index, lowest, "not yet");
  quality = nextFrameQuality(quality, fast);
  assert.deepEqual(quality, { index: lowest - 1, fast: 0 });
});

test("frames keep a one-second beat: small delays never add up, a long one makes no burst", () => {
  let due = 0;
  for (let n = 0; n < 600; n += 1) due = nextFrameDue(due, due + 20);
  assert.equal(due, 600_000, "ten minutes of slightly late timers is still 600 frames");
  assert.equal(nextFrameDue(1_000, 4_300), 5_300);
});
