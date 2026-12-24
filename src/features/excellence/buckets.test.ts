import { test } from "node:test";
import assert from "node:assert/strict";
import { unpackBuckets } from "./buckets";

test("a packed month becomes the same buckets, in order", () => {
  const packed = {
    "11111111-1111-4111-8111-111111111111": {
      "2026-12-01": [["wash", "approved", 4, 9, null, true, 3, "13.5", 3], [null, "rejected", null, null, null, null, 1, 0, 0]],
      "2026-12-02": [["wash", "pending", null, null, 7, false, 2, 0, 0]],
    },
    "22222222-2222-4222-8222-222222222222": { "2026-12-01": [["oil", "approved", null, null, null, null, 1, 0, 0]] },
  };
  const buckets = unpackBuckets(packed);
  assert.deepEqual(buckets.map((b) => [b.workerId[0], b.day, b.taskType, b.status, b.tasks]), [
    ["1", "2026-12-01", "wash", "approved", 3], ["1", "2026-12-01", null, "rejected", 1], ["1", "2026-12-02", "wash", "pending", 2], ["2", "2026-12-01", "oil", "approved", 1],
  ]);
  assert.deepEqual(buckets[0], { workerId: "11111111-1111-4111-8111-111111111111", day: "2026-12-01", taskType: "wash", status: "approved", rating: 4, followupRating: 9, followupStars: null, onTime: true, tasks: 3, stars: 13.5, starred: 3 });
});

test("a month without finished tasks has no buckets", () => {
  assert.deepEqual(unpackBuckets({}), []);
  assert.deepEqual(unpackBuckets(null), []);
});
