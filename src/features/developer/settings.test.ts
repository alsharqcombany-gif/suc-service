import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { jobFigures, missingSetup, SETUP_KEYS, type SetupInput } from "./settings";

const ready: SetupInput = { dailyJobs: true, translationKey: true, auditSeal: true, proxies: 1, planSource: "supabase", auditFingerprint: true };

describe("the Developer's settings", () => {
  it("name only what is missing", () => {
    assert.deepEqual(missingSetup(ready), []);
    assert.deepEqual(missingSetup({ ...ready, dailyJobs: false, proxies: 0 }), ["dailyJobs", "visitorAddress"]);
    assert.deepEqual(missingSetup({ dailyJobs: false, translationKey: false, auditSeal: false, proxies: 0, planSource: "refused", auditFingerprint: false }), SETUP_KEYS);
    assert.deepEqual(missingSetup({ ...ready, planSource: "unreadable" }), [], "Supabase was slow; the key may be fine");
  });

  it("say what a job did, and when it was only allowed to count", () => {
    assert.deepEqual(jobFigures("file_retention", { photo: { deleting: true, due: 12, deleted: 10 }, voice: { deleting: false, due: 3 } }), { off: false, done: 10, waiting: 5 });
    assert.deepEqual(jobFigures("file_retention", { photo: { deleting: false, due: 12 }, voice: { deleting: false, due: 3 } }), { off: true, done: 0, waiting: 15 });
    assert.deepEqual(jobFigures("account_erasure", { erasing: true, due: 2, erased: 2 }), { off: false, done: 2, waiting: 0 });
    assert.deepEqual(jobFigures("translations", { translated: { translated: 40 } }), { off: false, done: 40, waiting: 0 });
    assert.deepEqual(jobFigures("translations", {}), { off: false, done: 0, waiting: 0 });
  });
});
