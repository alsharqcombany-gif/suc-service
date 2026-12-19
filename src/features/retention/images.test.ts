import { test } from "node:test";
import assert from "node:assert/strict";
import { groupByBucket, purgeExpiredImages, type RetentionClient } from "./images";

/** In-memory stand-in for the database functions and Storage. */
function fakeClient(files: { bucket: string; path: string }[], fail: { remove?: boolean; mark?: boolean } = {}) {
  const purged = new Set<string>();
  const removed: string[] = [];
  const key = (bucket: string, path: string) => `${bucket}/${path}`;
  const client: RetentionClient = {
    rpc: async (fn, args) => {
      if (fn === "image_retention_candidates") {
        return { data: files.filter((f) => !purged.has(key(f.bucket, f.path))).slice(0, Number(args.p_limit)), error: null };
      }
      if (fn === "mark_images_purged") {
        if (fail.mark) return { data: null, error: { code: "42501" } };
        let n = 0;
        for (const path of args.p_paths as string[]) if (!purged.has(key(String(args.p_bucket), path))) { purged.add(key(String(args.p_bucket), path)); n += 1; }
        return { data: n, error: null };
      }
      throw new Error(`unexpected rpc ${fn}`);
    },
    storage: {
      from: (bucket) => ({
        remove: async (paths) => {
          if (fail.remove) return { error: { message: "storage down" } };
          removed.push(...paths.map((path) => key(bucket, path)));
          return { error: null };
        },
      }),
    },
  };
  return { client, purged, removed };
}

const far = () => Date.now() + 60_000;

test("deletes every expired file across buckets, in batches, then records them", async () => {
  const files = Array.from({ length: 7 }, (_, i) => ({ bucket: i % 2 ? "worker-work-photos" : "maintenance-photos", path: `p${i}.jpg` }));
  const { client, purged, removed } = fakeClient(files);
  const result = await purgeExpiredImages(client, { deadline: far(), batch: 3 });
  assert.equal(result.deleted, 7);
  assert.equal(result.complete, true);
  assert.equal(result.batches, 3);
  assert.deepEqual(result.byBucket, { "maintenance-photos": 4, "worker-work-photos": 3 });
  assert.equal(purged.size, 7);
  assert.equal(removed.length, 7);
});

test("nothing expired: no deletes, complete", async () => {
  const { client, removed } = fakeClient([]);
  const result = await purgeExpiredImages(client, { deadline: far() });
  assert.deepEqual(result, { deleted: 0, batches: 0, byBucket: {}, complete: true });
  assert.equal(removed.length, 0);
});

test("a Storage failure stops the run and records nothing as deleted", async () => {
  const { client, purged } = fakeClient([{ bucket: "support-attachments", path: "a.jpg" }], { remove: true });
  await assert.rejects(purgeExpiredImages(client, { deadline: far() }), /remove support-attachments/);
  assert.equal(purged.size, 0);
});

test("a recording failure stops the run (the file is deleted again next run)", async () => {
  const { client } = fakeClient([{ bucket: "support-attachments", path: "a.jpg" }], { mark: true });
  await assert.rejects(purgeExpiredImages(client, { deadline: far() }), /mark support-attachments/);
});

test("past the deadline: stops and reports incomplete", async () => {
  const { client, removed } = fakeClient([{ bucket: "maintenance-photos", path: "a.jpg" }]);
  const result = await purgeExpiredImages(client, { deadline: 0 });
  assert.equal(result.complete, false);
  assert.equal(removed.length, 0);
});

test("malformed candidate rows are ignored", () => {
  const groups = groupByBucket([{ bucket: "maintenance-photos", path: "x.jpg" }, { bucket: 1, path: "y" }, { bucket: "b", path: "" }, null]);
  assert.deepEqual([...groups], [["maintenance-photos", ["x.jpg"]]]);
  assert.equal(groupByBucket(null).size, 0);
});
