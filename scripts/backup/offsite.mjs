#!/usr/bin/env node
// The encrypted copy of the backups outside this computer (user decision 2026-12-24), made with restic.
//
// restic encrypts everything on this computer before it is sent (AES-256, names included), so the storage provider
// only ever holds unreadable data. export-data.mjs calls pushOffsite() after every good backup. By hand:
//
//   node scripts/backup/offsite.mjs init                    once, on an empty bucket
//   node scripts/backup/offsite.mjs status                  what is stored
//   node scripts/backup/offsite.mjs verify                  reads EVERYTHING back and checks it
//   node scripts/backup/offsite.mjs restore --to DIR [--data ID]   newest (or a chosen) backup, ready for restore.mjs
//
// Settings (.env.local of the backup computer only; never in Vercel, never in git):
//   BACKUP_OFFSITE_REPOSITORY      s3:https://<endpoint>/<bucket>   not set: no copy is made
//   BACKUP_OFFSITE_KEY_ID, BACKUP_OFFSITE_KEY    a key that opens this one bucket and nothing else
//   BACKUP_OFFSITE_PASSWORD_FILE   file with the encryption password. WITHOUT IT NOBODY CAN RESTORE: keep it in a
//                                  password manager and on paper as well, not only on this computer
//   BACKUP_RESTIC                  path of the restic program (default: restic)
//   BACKUP_EXPIRE_DELETED_FILES    "true": copies of photos and recordings that the 90-day cleanup deleted from the
//                                  live system are removed from the backups 90 days after that. Otherwise only counted
//
// Two kinds of snapshot, so that expiring files can never touch business records:
//   data    one backup folder (every table, the accounts, the list of files): 30 daily, 12 weekly and 24 monthly are kept
//   files   the uploaded files that are not deleted. A deleted one is in no new snapshot, and leaves with the last old one
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

/** How long the backups keep a file after the live system deleted it. */
export const KEEP_DELETED_DAYS = 90;
const DAY = 24 * 60 * 60_000;
const DATA_KEEP = ["--keep-daily", "30", "--keep-weekly", "12", "--keep-monthly", "24"];

export function loadEnv() {
  const env = { ...process.env };
  const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../.env.local");
  if (!fs.existsSync(file)) return env;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m && env[m[1]] === undefined) env[m[1]] = m[2].trim().replace(/^"|"$/g, "");
  }
  return env;
}

/** Runs restic and returns its output. Its secrets travel in the environment, never in the command line. */
function restic(env, args, { cwd } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(env.BACKUP_RESTIC || "restic", ["--json", "--retry-lock", "2m", ...args], {
      cwd, stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: process.env.PATH, HOME: os.homedir(), RESTIC_REPOSITORY: env.BACKUP_OFFSITE_REPOSITORY, RESTIC_PASSWORD_FILE: env.BACKUP_OFFSITE_PASSWORD_FILE,
        AWS_ACCESS_KEY_ID: env.BACKUP_OFFSITE_KEY_ID ?? "", AWS_SECRET_ACCESS_KEY: env.BACKUP_OFFSITE_KEY ?? "",
      },
    });
    const out = [];
    const err = [];
    child.stdout.on("data", (chunk) => out.push(chunk));
    child.stderr.on("data", (chunk) => err.push(chunk));
    child.on("error", (error) => reject(new Error(error.code === "ENOENT" ? "restic is not installed (BACKUP_RESTIC)" : error.message)));
    child.on("close", (code) => {
      const text = Buffer.concat(out).toString("utf8");
      if (code === 0) return resolve(text);
      const reason = Buffer.concat(err).toString("utf8").trim().split("\n").map((line) => { try { return JSON.parse(line).message ?? line; } catch { return line; } }).filter(Boolean).at(-1);
      reject(new Error(`restic ${args[0]} failed (${code}): ${String(reason ?? "").slice(0, 300)}`));
    });
  });
}

const lines = (text) => text.split("\n").filter(Boolean).map((line) => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
const summaryOf = (text) => lines(text).findLast((line) => line.message_type === "summary") ?? {};

/** Files the 90-day cleanup really deleted from the live system, from the backup's own copy of that list. */
export function deletedFiles(dataDir) {
  const list = path.join(dataDir, "tables", "file_deletions.ndjson.gz");
  if (!fs.existsSync(list)) return new Map();
  const rows = zlib.gunzipSync(fs.readFileSync(list)).toString("utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  return new Map(rows.filter((row) => row.deleted_at).map((row) => [`${row.bucket}/${row.path}`, Date.parse(row.deleted_at)]));
}

/** Every file of the mirror, as "bucket/path". */
function mirrorFiles(root) {
  const storage = path.join(root, "storage");
  if (!fs.existsSync(storage)) return [];
  return fs.readdirSync(storage, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => path.relative(storage, path.join(entry.parentPath, entry.name)));
}

/**
 * Sorts the mirror: `keep` goes to the next snapshot; `waiting` was deleted from the live system and is kept here for
 * now; `due` was deleted at least 90 days ago. A file that is gone from the live system for any other reason is kept.
 */
export function sortMirror(files, live, deleted, now) {
  const sorted = { keep: [], waiting: [], due: [], gone: [] };
  for (const file of files) {
    const at = live.has(file) ? undefined : deleted.get(file);
    if (at === undefined) {
      sorted.keep.push(file);
      if (!live.has(file)) sorted.gone.push(file);
    } else (now - at >= KEEP_DELETED_DAYS * DAY ? sorted.due : sorted.waiting).push(file);
  }
  return sorted;
}

/** One file, literally: restic reads these as patterns. */
const excludePattern = (file) => file.replace(/[\\*?[\]]/g, "\\$&").replaceAll("$", "$$$$");

const liveFiles = (dataDir) => new Set(JSON.parse(fs.readFileSync(path.join(dataDir, "storage-index.json"), "utf8")).map((file) => `${file.bucket}/${file.path}`));

/** Copies of deleted files in the local mirror whose 90 days are over: removed only with the switch, otherwise counted. */
export function expireMirror(root, dataDir, env, now = Date.now()) {
  const sorted = sortMirror(mirrorFiles(root), liveFiles(dataDir), deletedFiles(dataDir), now);
  const enabled = env.BACKUP_EXPIRE_DELETED_FILES === "true";
  if (enabled) for (const file of sorted.due) fs.rmSync(path.join(root, "storage", file), { force: true });
  return { waiting: sorted.waiting.length, due: sorted.due.length, removed: enabled ? sorted.due.length : 0, gone: sorted.gone.length };
}

/** Sends the finished backup folder and the files; checks the repository, and a different thirtieth of all data every day. null: not set up. */
export async function pushOffsite(root, dataDir, env, now = Date.now()) {
  if (!env.BACKUP_OFFSITE_REPOSITORY) return null;
  if (!env.BACKUP_OFFSITE_PASSWORD_FILE || !fs.existsSync(env.BACKUP_OFFSITE_PASSWORD_FILE)) throw new Error("BACKUP_OFFSITE_PASSWORD_FILE is missing");
  const started = Date.now();
  const host = ["--host", "suc-backup"];
  const { keep, waiting, due } = sortMirror(mirrorFiles(root), liveFiles(dataDir), deletedFiles(dataDir), now);
  const data = summaryOf(await restic(env, ["backup", ...host, "--tag", "data", path.basename(dataDir)], { cwd: root }));
  const excluded = path.join(root, ".offsite-exclude");
  fs.writeFileSync(excluded, [...waiting, ...due].map((file) => `${excludePattern(path.join(root, "storage", file))}\n`).join(""), { mode: 0o600 });
  const stored = summaryOf(await restic(env, ["backup", ...host, "--tag", "files", "--exclude-file", excluded, "storage"], { cwd: root }).finally(() => fs.rmSync(excluded, { force: true })));
  if (!data.snapshot_id || !stored.snapshot_id || stored.total_files_processed !== keep.length) throw new Error(`incomplete copy: ${stored.total_files_processed ?? 0} of ${keep.length} files`);
  await restic(env, ["forget", ...host, "--tag", "data", "--group-by", "host,tags", ...DATA_KEEP]);
  if (env.BACKUP_EXPIRE_DELETED_FILES === "true") {
    // Counted from the newest snapshot: if backups stop, nothing more expires.
    await restic(env, ["forget", ...host, "--tag", "files", "--group-by", "host,tags", "--keep-within", `${KEEP_DELETED_DAYS}d`]);
    await restic(env, ["prune"]);
  }
  await restic(env, ["check", "--read-data-subset", `${(Math.floor(now / DAY) % 30) + 1}/30`]);
  return { data: data.snapshot_id.slice(0, 8), files: stored.snapshot_id.slice(0, 8), file_count: keep.length, sent_bytes: (data.data_added_packed ?? 0) + (stored.data_added_packed ?? 0), seconds: Math.round((Date.now() - started) / 1000), checked: true };
}

/** Newest "data" and "files" snapshots; the files as they were at (or first after) the chosen backup. */
async function restore(env, to, wanted) {
  if (fs.existsSync(to) && fs.readdirSync(to).length) throw new Error(`${to} is not empty`);
  const all = JSON.parse(await restic(env, ["snapshots"])).sort((a, b) => a.time.localeCompare(b.time));
  const data = all.filter((s) => s.tags?.includes("data")).findLast((s) => !wanted || s.id.startsWith(wanted));
  if (!data) throw new Error("no such backup");
  const sets = all.filter((s) => s.tags?.includes("files"));
  const files = sets.find((s) => s.time >= data.time) ?? sets.at(-1);
  if (!files) throw new Error("no files snapshot");
  fs.mkdirSync(to, { recursive: true, mode: 0o700 });
  for (const snapshot of [data, files]) await restic(env, ["restore", snapshot.id, "--target", to, "--verify"]);
  return path.join(to, path.basename(data.paths[0]));
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const option = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const env = loadEnv();
  if (!env.BACKUP_OFFSITE_REPOSITORY) throw new Error("BACKUP_OFFSITE_REPOSITORY is not set");
  if (command === "init") {
    await restic(env, ["init"]);
    console.log("ready. Keep the password file's content in a password manager and on paper: without it nothing can be restored.");
  } else if (command === "status") {
    for (const s of JSON.parse(await restic(env, ["snapshots"]))) console.log(s.short_id, s.time.slice(0, 19), s.tags?.join(","), `${s.summary?.total_files_processed ?? "?"} files`);
    console.log(JSON.stringify(JSON.parse(await restic(env, ["stats", "--mode", "raw-data"]))));
  } else if (command === "verify") {
    await restic(env, ["check", "--read-data"]);
    console.log("every stored byte was read back and is intact");
  } else if (command === "restore") {
    const folder = await restore(env, path.resolve((option("--to") ?? "").replace(/^~/, os.homedir()) || (() => { throw new Error("--to <empty folder> is required"); })()), option("--data"));
    console.log(`restored to ${folder}\nnext: node scripts/backup/restore.mjs --from "${folder}"`);
  } else throw new Error("use init, status, verify or restore");
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((error) => { console.error(`FAILED ${error.message}`); process.exit(1); });
