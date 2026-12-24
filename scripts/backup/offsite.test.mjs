import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { test } from "node:test";
import { expireMirror, KEEP_DELETED_DAYS, pushOffsite, sortMirror } from "./offsite.mjs";

const DAY = 24 * 60 * 60_000;
const now = Date.parse("2027-08-01T04:30:00Z");

test("only files the cleanup deleted leave the backups, and only after 90 days", () => {
  const deleted = new Map([["p/old.jpg", now - 90 * DAY], ["p/recent.jpg", now - 90 * DAY + 1], ["p/back.jpg", now - 400 * DAY]]);
  const sorted = sortMirror(["p/live.jpg", "p/old.jpg", "p/recent.jpg", "p/lost.jpg", "p/back.jpg"], new Set(["p/live.jpg", "p/back.jpg"]), deleted, now);
  assert.equal(KEEP_DELETED_DAYS, 90);
  assert.deepEqual(sorted.due, ["p/old.jpg"]);
  assert.deepEqual(sorted.waiting, ["p/recent.jpg"]);
  // Gone without the cleanup (a mistake, a removed account): never expires by itself. On live again: kept.
  assert.deepEqual(sorted.keep, ["p/live.jpg", "p/lost.jpg", "p/back.jpg"]);
  assert.deepEqual(sorted.gone, ["p/lost.jpg"]);
});

test("the mirror loses a due copy only with the switch, and nothing else ever", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "suc-offsite-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const data = path.join(root, "data-20270801T043000Z");
  fs.mkdirSync(path.join(data, "tables"), { recursive: true });
  fs.mkdirSync(path.join(root, "storage", "p"), { recursive: true });
  for (const name of ["live.jpg", "old.jpg", "recent.jpg", "asked.jpg"]) fs.writeFileSync(path.join(root, "storage", "p", name), name);
  fs.writeFileSync(path.join(data, "storage-index.json"), JSON.stringify([{ bucket: "p", path: "live.jpg" }]));
  const row = (name, at) => JSON.stringify({ bucket: "p", path: name, deleted_at: at });
  fs.writeFileSync(path.join(data, "tables", "file_deletions.ndjson.gz"), zlib.gzipSync([row("old.jpg", new Date(now - 91 * DAY)), row("recent.jpg", new Date(now - DAY)), row("asked.jpg", null)].join("\n")));
  const files = () => fs.readdirSync(path.join(root, "storage", "p")).sort();
  for (const value of [undefined, "", "1", "TRUE", "yes"]) assert.deepEqual(expireMirror(root, data, { BACKUP_EXPIRE_DELETED_FILES: value }, now), { waiting: 1, due: 1, removed: 0, gone: 1 });
  assert.equal(files().length, 4);
  assert.equal(expireMirror(root, data, { BACKUP_EXPIRE_DELETED_FILES: "true" }, now).removed, 1);
  assert.deepEqual(files(), ["asked.jpg", "live.jpg", "recent.jpg"]);
});

test("without a repository no copy is made; without its password file the run fails", async () => {
  assert.equal(await pushOffsite("/nowhere", "/nowhere", {}), null);
  await assert.rejects(pushOffsite("/nowhere", "/nowhere", { BACKUP_OFFSITE_REPOSITORY: "s3:https://example.invalid/b", BACKUP_OFFSITE_PASSWORD_FILE: "/nowhere/key" }), /PASSWORD_FILE is missing/);
});
