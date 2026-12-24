import { test } from "node:test";
import assert from "node:assert/strict";
import { deleteDueFiles, deletionEnabled, groupByBucket, summarizeDueFiles, type FileKind, type RetentionClient } from "./files";

type Stored = { bucket: string; path: string; kind: FileKind; due: boolean };
const key = (bucket: string, path: string) => `${bucket}/${path}`;

/** In-memory stand-in for the database functions and Storage, with the same promises as the migration. */
function fake(files: Stored[], fail: { remove?: string; confirm?: boolean; keep?: string } = {}) {
  const storage = new Set(files.map((file) => key(file.bucket, file.path)));
  const chosen = new Map<string, Stored>();
  const done = new Set<string>();
  const client: RetentionClient = {
    rpc: async (fn, args) => {
      if (fn === "file_retention_begin") {
        const open = [...chosen.values()].filter((file) => file.kind === args.p_kind && !done.has(key(file.bucket, file.path)));
        const next = files.filter((file) => file.due && file.kind === args.p_kind && storage.has(key(file.bucket, file.path)) && !chosen.has(key(file.bucket, file.path)));
        const rows = [...open, ...next].slice(0, Number(args.p_limit));
        for (const file of rows) chosen.set(key(file.bucket, file.path), file);
        return { data: rows.map(({ bucket, path }) => ({ bucket, path })), error: null };
      }
      if (fn === "file_retention_done") {
        if (fail.confirm) return { data: null, error: { code: "57014" } };
        const paths = (args.p_paths as string[]).map((path) => key(String(args.p_bucket), path)).filter((name) => chosen.has(name) && !storage.has(name));
        for (const name of paths) done.add(name);
        return { data: paths.length, error: null };
      }
      if (fn === "file_retention_summary") return { data: { days: 90, due: files.filter((file) => file.due && file.kind === args.p_kind).length }, error: null };
      throw new Error(`unexpected rpc ${fn}`);
    },
    storage: { from: (bucket) => ({ remove: async (paths) => {
      if (fail.remove === bucket) return { error: { message: "storage down" } };
      for (const path of paths) if (path !== fail.keep) storage.delete(key(bucket, path));
      return { error: null };
    } }) },
  };
  return { client, storage, chosen, done, fail };
}

const files: Stored[] = [
  ...Array.from({ length: 7 }, (_, i): Stored => ({ bucket: i % 2 ? "worker-work-photos" : "maintenance-photos", path: `due${i}.jpg`, kind: "photo", due: true })),
  { bucket: "worker-work-photos", path: "recent.jpg", kind: "photo", due: false },
  { bucket: "worker-work-voice", path: "due.webm", kind: "voice", due: true },
];
const far = () => Date.now() + 60_000;

test("deletes every due file of one kind in batches, and nothing else", async () => {
  const { client, storage } = fake(files);
  const result = await deleteDueFiles(client, "photo", { deadline: far(), batch: 3 });
  assert.deepEqual(result, { deleted: 7, byBucket: { "maintenance-photos": 4, "worker-work-photos": 3 }, complete: true, errors: [] });
  assert.deepEqual([...storage].sort(), ["worker-work-photos/recent.jpg", "worker-work-voice/due.webm"]);
});

test("running again deletes nothing more", async () => {
  const { client } = fake(files);
  await deleteDueFiles(client, "photo", { deadline: far() });
  assert.deepEqual(await deleteDueFiles(client, "photo", { deadline: far() }), { deleted: 0, byBucket: {}, complete: true, errors: [] });
});

test("a Storage failure is reported, the other bucket is still done, and the next run finishes", async () => {
  const state = fake(files, { remove: "maintenance-photos" });
  const first = await deleteDueFiles(state.client, "photo", { deadline: far() });
  assert.equal(first.complete, false);
  assert.equal(first.deleted, 3);
  assert.match(first.errors[0], /remove maintenance-photos: storage down/);
  state.fail.remove = undefined;
  assert.deepEqual(await deleteDueFiles(state.client, "photo", { deadline: far() }), { deleted: 4, byBucket: { "maintenance-photos": 4 }, complete: true, errors: [] });
});

test("deleted but not confirmed: reported, and confirmed on the next run", async () => {
  const state = fake(files, { confirm: true });
  const first = await deleteDueFiles(state.client, "voice", { deadline: far() });
  assert.equal(first.deleted, 0);
  assert.match(first.errors[0], /confirm worker-work-voice/);
  state.fail.confirm = false;
  assert.equal((await deleteDueFiles(state.client, "voice", { deadline: far() })).deleted, 1);
});

test("a file Storage kept is never counted as deleted", async () => {
  const { client } = fake(files, { keep: "due.webm" });
  const result = await deleteDueFiles(client, "voice", { deadline: far() });
  assert.deepEqual(result, { deleted: 0, byBucket: { "worker-work-voice": 0 }, complete: false, errors: ["1 files still in worker-work-voice"] });
});

test("past the deadline: nothing is deleted and the run is not complete", async () => {
  const { client, chosen } = fake(files);
  assert.equal((await deleteDueFiles(client, "photo", { deadline: 0 })).complete, false);
  assert.equal(chosen.size, 0);
});

test("the preview deletes nothing", async () => {
  const { client, storage, chosen } = fake(files);
  assert.equal((await summarizeDueFiles(client, "photo")).due, 7);
  assert.equal(storage.size, files.length);
  assert.equal(chosen.size, 0);
});

test("each kind has its own switch, and only the exact word turns it on", () => {
  assert.equal(deletionEnabled("photo", {}), false);
  for (const value of ["", "1", "TRUE", "yes", " true"]) assert.equal(deletionEnabled("photo", { IMAGE_RETENTION_ENABLED: value }), false, value);
  assert.equal(deletionEnabled("photo", { IMAGE_RETENTION_ENABLED: "true" }), true);
  assert.equal(deletionEnabled("voice", { IMAGE_RETENTION_ENABLED: "true" }), false);
  assert.equal(deletionEnabled("voice", { VOICE_RETENTION_ENABLED: "true" }), true);
});

test("malformed rows are ignored", () => {
  assert.deepEqual([...groupByBucket([{ bucket: "a", path: "x.jpg" }, { bucket: 1, path: "y" }, { bucket: "b", path: "" }, { bucket: "", path: "z" }, null])], [["a", ["x.jpg"]]]);
  assert.equal(groupByBucket(null).size, 0);
});
