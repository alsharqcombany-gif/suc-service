#!/usr/bin/env node
// Logical backup of SUC Services data (production audit v4, 2026-12-16).
//
// Why: the Supabase Free plan has no backups at all. This export runs with the server-only
// SUPABASE_SECRET_KEY already used by the app (no database password needed) and writes:
//   tables/<table>.ndjson.gz   every row of every public table/view (keyset-paged by primary key)
//   auth-users.ndjson.gz       Auth accounts: id, email, phone, app/user metadata, timestamps
//                              (Supabase's admin API does not return password hashes: restored
//                              accounts must reset their password; the pg_dump workflow keeps them)
//   storage/<bucket>/<path>    every Storage object, mirrored incrementally (--storage)
//   manifest.json              row counts, byte sizes and SHA-256 of every file
// Then it re-reads every file and checks counts and checksums before reporting success.
//
// Schema is NOT exported here: it is the migrations in supabase/migrations (in git).
// Restore procedure: docs/operations/BACKUP-AND-RECOVERY.md.
//
// Usage:  node scripts/backup/export-data.mjs [--storage] [--out DIR] [--keep N]
// Env:    reads NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY from the environment or .env.local.
//         BACKUP_DATABASE_URL (recommended): connection string of the read-only account backup_reader (migration
//           20261223240000 and 20261224170000). Tables and accounts are then read with it, all at one moment in time, and
//           auth-identities.ndjson.gz is added. BACKUP_DATABASE_CA: path of Supabase's database certificate. Without it they are read with the secret key.
//         BACKUP_ALERT_WEBHOOK_URL (optional): POSTed a JSON message when the backup fails.
//         BACKUP_GPG_RECIPIENT (optional): after verification the data folder is packed into
//           data-<stamp>.tar.gpg encrypted to this public key, checked, and the plain folder removed.
//           The private key must be kept elsewhere: without it the backup cannot be restored.
//         BACKUP_OFFSITE_… (recommended): the encrypted copy outside this computer, see offsite.mjs. When it is set up and
//           fails, the run counts as failed; the local backup stays.
// Every run (succeeded or failed) is recorded in the database (public.record_backup_run,
// job "backup-local") so the Developer dashboard shows the age of the last verified backup.
// Only one run at a time: a second run while one is in progress exits without doing anything.
// A table that cannot be read does not stop the rest: everything else and the files are still saved and the folder is
// kept, but the run counts as failed ("INCOMPLETE", with the tables' names) until it is fixed.
// Exit:   0 verified backup written (or skipped: another run in progress); 1 failure (logged to <out>/backup.log).
// Output contains personal data: the directory is created owner-only (0700). Keep it outside the
// repository and copy it to a second, independent location (see the recovery document).
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import os from "node:os";
import { execFileSync } from "node:child_process";
import pg from "pg";
import { createClient } from "@supabase/supabase-js";
import { expireMirror, loadEnv, pushOffsite } from "./offsite.mjs";

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name, fallback) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : fallback; };

const env = loadEnv();
const URL_ = env.NEXT_PUBLIC_SUPABASE_URL;
const KEY = env.SUPABASE_SECRET_KEY;
const ROOT = path.resolve(option("--out", path.join(os.homedir(), "suc-backups")));
const KEEP = Math.max(1, Number(option("--keep", "14")) || 14);
const PAGE = 1000;
/** Throttle counters and one-time sign-in tokens: they expire and have no recovery value. Any other unreadable table makes the backup incomplete. */
const EPHEMERAL = new Set(["registration_rate_limits", "registration_handoffs", "password_recovery_codes"]);
/** Secrets a restore does not need, never written to a backup (a person waiting for approval sets a new password). */
const WITHHELD = { registration_requests: ["password_hash", "device_token_hash"] };
const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z";
const DIR = path.join(ROOT, `data-${stamp}`);
const LOG = path.join(ROOT, "backup.log");
const LOCK = path.join(ROOT, ".backup.lock");
const STARTED_AT = new Date().toISOString();

function log(message) {
  const line = `${new Date().toISOString()} ${message}\n`;
  process.stdout.write(line);
  try { fs.appendFileSync(LOG, line, { mode: 0o600 }); } catch { /* log dir may not exist yet */ }
}

async function alert(message) {
  if (!env.BACKUP_ALERT_WEBHOOK_URL) return;
  try {
    await fetch(env.BACKUP_ALERT_WEBHOOK_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: `SUC backup FAILED: ${message}` }), signal: AbortSignal.timeout(10_000) });
  } catch { /* the log and exit code still report it */ }
}

/** 42501: the account may not read this table. */
class UnreadableError extends Error {}

const sha256 = (buffer) => crypto.createHash("sha256").update(buffer).digest("hex");

/** Writes rows (objects, or JSON text) as gzipped NDJSON and returns its manifest entry. */
function writeRows(file, rows) {
  const body = zlib.gzipSync(Buffer.from(rows.map((r) => (typeof r === "string" ? r : JSON.stringify(r))).join("\n") + (rows.length ? "\n" : ""), "utf8"), { level: 9 });
  fs.writeFileSync(file, body, { mode: 0o600 });
  return { file: path.relative(DIR, file), rows: rows.length, bytes: body.length, sha256: sha256(body) };
}

async function relations() {
  const res = await fetch(`${URL_}/rest/v1/`, { headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, Accept: "application/openapi+json" }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`schema listing failed (HTTP ${res.status})`);
  const spec = await res.json();
  return Object.entries(spec.definitions ?? {}).map(([name, def]) => ({
    name,
    keys: Object.entries(def.properties ?? {}).filter(([, p]) => /<pk\/>/.test(p.description ?? "")).map(([c]) => c),
  })).sort((a, b) => a.name.localeCompare(b.name));
}

/** Every row, keyset-paged by the primary key (stable while rows are being written). */
async function exportTable(db, { name, keys }) {
  const rows = [];
  if (keys.length === 0) {
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await db.from(name).select("*").range(from, from + PAGE - 1);
      if (error) throw new (error.code === "42501" ? UnreadableError : Error)(`${name}: ${error.code ?? ""} ${error.message}`);
      rows.push(...data);
      if (data.length < PAGE) return rows;
    }
  }
  let last = null;
  for (;;) {
    let q = db.from(name).select("*");
    for (const k of keys) q = q.order(k, { ascending: true });
    if (last) {
      // (k1, k2, …) > (v1, v2, …) as an OR of prefixes; values are quoted for PostgREST.
      const quote = (v) => `"${String(v).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
      const parts = keys.map((k, i) => [...keys.slice(0, i).map((p) => `${p}.eq.${quote(last[p])}`), `${k}.gt.${quote(last[k])}`]);
      q = keys.length === 1 ? q.gt(keys[0], last[keys[0]]) : q.or(parts.map((p) => `and(${p.join(",")})`).join(","));
    }
    const { data, error } = await q.limit(PAGE);
    if (error) throw new (error.code === "42501" ? UnreadableError : Error)(`${name}: ${error.code ?? ""} ${error.message}`);
    rows.push(...data);
    if (data.length < PAGE) return rows;
    last = data[data.length - 1];
  }
}

/** The server is always verified: `caFile` is Supabase's certificate (Database settings → SSL configuration). */
const databaseTls = (url, caFile) => (/@(localhost|127\.0\.0\.1)[:/]/.test(url) ? false : { rejectUnauthorized: true, ca: caFile ? fs.readFileSync(caFile, "utf8") : undefined });

/**
 * Tables and accounts through backup_reader, from one snapshot, so rows never refer to rows the backup lacks.
 * Returns the list of files at the same moment, or null where the account may not read it.
 */
async function exportDatabase(connectionString, manifest) {
  const client = new pg.Client({ connectionString, ssl: databaseTls(connectionString, env.BACKUP_DATABASE_CA), statement_timeout: 120_000 });
  await client.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const tables = await client.query(`SELECT c.relname AS name,
        ARRAY(SELECT a.attname::text FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum) AS columns,
        ARRAY(SELECT a.attname::text FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped AND NOT has_column_privilege(c.oid, a.attnum, 'SELECT')) AS refused,
        ARRAY(SELECT a.attname::text FROM pg_index i JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = c.oid AND i.indisprimary) AS keys
      FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND NOT c.relispartition ORDER BY 1`);
    const read = async (from) => (await client.query(`SELECT to_jsonb(t)::text AS row FROM ${from} t`)).rows.map((r) => r.row);
    // Without password hashes, sessions or tokens: migration 20261224170000.
    const accounts = async (name) => (await client.query(`SELECT account::text AS row FROM public.${name}() AS account`)).rows.map((r) => r.row);
    for (const { name, columns, refused, keys } of tables.rows.filter((t) => !EPHEMERAL.has(t.name))) {
      const wanted = columns.filter((column) => !WITHHELD[name]?.includes(column));
      if (wanted.some((column) => refused.includes(column))) { manifest.missing.push(name); continue; }
      const list = wanted.map((column) => client.escapeIdentifier(column)).join(", ");
      manifest.files.push({ table: name, keys, ...writeRows(path.join(DIR, "tables", `${name}.ndjson.gz`), await read(`(SELECT ${list} FROM public.${client.escapeIdentifier(name)})`)) });
    }
    manifest.files.push({ table: "auth.users", ...writeRows(path.join(DIR, "auth-users.ndjson.gz"), await accounts("backup_auth_users")) });
    manifest.files.push({ table: "auth.identities", ...writeRows(path.join(DIR, "auth-identities.ndjson.gz"), await accounts("backup_auth_identities")) });
    // Numbering (trip, card and transaction numbers, emp… usernames) must go on where it stopped.
    manifest.sequences = Object.fromEntries((await client.query("SELECT c.relname, pg_sequence_last_value(c.oid)::text AS last FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'S' ORDER BY 1")).rows.filter((s) => s.last !== null).map((s) => [s.relname, s.last]));
    const canList = (await client.query("SELECT has_schema_privilege('storage', 'USAGE') AND has_column_privilege('storage.objects', 'metadata', 'SELECT') AS ok")).rows[0].ok;
    const files = canList ? (await client.query("SELECT bucket_id AS bucket, name AS key, coalesce((metadata->>'size')::bigint, -1)::text AS size, metadata->>'mimetype' AS mimetype FROM storage.objects ORDER BY 1, 2")).rows.map((f) => ({ ...f, size: Number(f.size) })) : null;
    await client.query("COMMIT");
    return files;
  } finally {
    await client.end();
  }
}

/** The same through the API with the secret key (no BACKUP_DATABASE_URL). */
async function exportOverApi(db, manifest) {
  for (const relation of (await relations()).filter((r) => !EPHEMERAL.has(r.name))) {
    try {
      const withheld = WITHHELD[relation.name] ?? [];
      const rows = (await exportTable(db, relation)).map((row) => (withheld.length ? Object.fromEntries(Object.entries(row).filter(([column]) => !withheld.includes(column))) : row));
      manifest.files.push({ table: relation.name, keys: relation.keys, ...writeRows(path.join(DIR, "tables", `${relation.name}.ndjson.gz`), rows) });
    } catch (error) {
      if (!(error instanceof UnreadableError)) throw error;
      manifest.missing.push(relation.name);
    }
  }
  manifest.files.push({ table: "auth.users", ...writeRows(path.join(DIR, "auth-users.ndjson.gz"), await exportUsers(db)) });
}

async function exportUsers(db) {
  const users = [];
  for (let page = 1; page < 1000; page++) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw new Error(`auth users: ${error.code ?? ""} ${error.message}`);
    users.push(...data.users.map((u) => ({ id: u.id, email: u.email, phone: u.phone, app_metadata: u.app_metadata, user_metadata: u.user_metadata, created_at: u.created_at, last_sign_in_at: u.last_sign_in_at, banned_until: u.banned_until ?? null, email_confirmed_at: u.email_confirmed_at })));
    if (data.users.length < 1000) return users;
  }
  throw new Error("auth users: too many pages");
}

/** One file of the mirror (ROOT/storage, shared across runs): downloaded only when it is new or its size changed. */
async function mirrorFile(db, { bucket, key, size, mimetype }) {
  const folder = path.join(ROOT, "storage", bucket);
  const target = path.join(folder, key);
  if (!target.startsWith(folder + path.sep)) throw new Error(`unsafe object path ${bucket}/${key}`);
  let have = fs.existsSync(target) ? fs.statSync(target).size : -2;
  if (have !== size) {
    const { data: blob, error } = await db.storage.from(bucket).download(key);
    if (error) throw new Error(`download ${bucket}/${key}: ${error.message}`);
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    fs.writeFileSync(target, Buffer.from(await blob.arrayBuffer()), { mode: 0o600 });
    have = fs.statSync(target).size;
  }
  return { bucket, path: key, bytes: have, expected: size, type: mimetype, sha256: sha256(fs.readFileSync(target)) };
}

/** Every file of every bucket, folder by folder through the API (about one request per folder). */
async function listOverApi(db) {
  const files = [];
  const { data: buckets, error } = await db.storage.listBuckets();
  if (error) throw new Error(`buckets: ${error.message}`);
  for (const bucket of buckets) {
    const queue = [""];
    while (queue.length) {
      const prefix = queue.shift();
      for (let offset = 0; ; offset += 1000) {
        const { data, error: listError } = await db.storage.from(bucket.id).list(prefix, { limit: 1000, offset, sortBy: { column: "name", order: "asc" } });
        if (listError) throw new Error(`list ${bucket.id}/${prefix}: ${listError.message}`);
        for (const item of data) {
          const key = prefix ? `${prefix}/${item.name}` : item.name;
          if (item.id === null) queue.push(key);
          else files.push({ bucket: bucket.id, key, size: Number(item.metadata?.size ?? -1), mimetype: item.metadata?.mimetype ?? null });
        }
        if (data.length < 1000) break;
      }
    }
  }
  return files;
}

/** Up to 8 files at a time; a single failure still fails the whole backup. */
async function mirrorStorage(db, listed) {
  const files = listed ?? (await listOverApi(db));
  const entries = [];
  for (let i = 0; i < files.length; i += 8) entries.push(...(await Promise.all(files.slice(i, i + 8).map((file) => mirrorFile(db, file)))));
  return entries;
}

function verify(manifest) {
  for (const entry of manifest.files) {
    const body = fs.readFileSync(path.join(DIR, entry.file));
    if (sha256(body) !== entry.sha256) throw new Error(`checksum mismatch: ${entry.file}`);
    const text = zlib.gunzipSync(body).toString("utf8");
    const rows = text ? text.split("\n").filter(Boolean).length : 0;
    if (rows !== entry.rows) throw new Error(`row count mismatch: ${entry.file} (${rows} ≠ ${entry.rows})`);
  }
  if (manifest.storage) {
    const wrong = manifest.storage.objects.filter((o) => o.bytes !== o.expected);
    if (wrong.length) throw new Error(`${wrong.length} storage objects have the wrong size`);
  }
}

function prune() {
  const runs = fs.readdirSync(ROOT).filter((d) => /^data-\d{8}T\d{6}Z(\.tar\.gpg)?$/.test(d)).sort();
  for (const old of runs.slice(0, Math.max(0, runs.length - KEEP))) fs.rmSync(path.join(ROOT, old), { recursive: true, force: true });
  return runs.length - Math.min(runs.length, Math.max(0, runs.length - KEEP));
}

/** Takes the run lock; false when another live run holds it (a lock left by a dead process is taken over). */
function takeLock() {
  fs.mkdirSync(ROOT, { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      fs.writeFileSync(LOCK, String(process.pid), { flag: "wx", mode: 0o600 });
      return true;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      const pid = Number(fs.readFileSync(LOCK, "utf8"));
      try { process.kill(pid, 0); return false; } catch { fs.rmSync(LOCK, { force: true }); }
    }
  }
  return false;
}
const releaseLock = () => { try { if (fs.readFileSync(LOCK, "utf8") === String(process.pid)) fs.rmSync(LOCK); } catch { /* already gone */ } };

/** Records the run for the Developer dashboard; a failure to record is logged, never hides the backup result. */
async function recordRun(status, details, error = null) {
  if (!URL_ || !KEY) return;
  try {
    const db = createClient(URL_, KEY, { auth: { persistSession: false, autoRefreshToken: false } });
    const result = await db.rpc("record_backup_run", { p_job: "backup-local", p_status: status, p_started_at: STARTED_AT, p_details: { host: os.hostname(), ...details }, p_error: error });
    if (result.error) log(`WARN could not record the run in the database (${result.error.code})`);
  } catch (e) {
    log(`WARN could not record the run in the database (${e instanceof Error ? e.name : "error"})`);
  }
}

/** Packs the verified data folder into <DIR>.tar.gpg for BACKUP_GPG_RECIPIENT, checks it, removes the plain folder. */
function encryptFolder() {
  const recipient = env.BACKUP_GPG_RECIPIENT;
  if (!recipient) return null;
  const target = `${DIR}.tar.gpg`;
  const tar = execFileSync("tar", ["-C", ROOT, "-cf", "-", path.basename(DIR)], { maxBuffer: 2 * 1024 ** 3 });
  execFileSync("gpg", ["--batch", "--yes", "--trust-model", "always", "--encrypt", "--recipient", recipient, "--output", target], { input: tar });
  // The packet listing proves a well-formed message encrypted to a public key; decryption needs the private key (kept elsewhere).
  const packets = execFileSync("gpg", ["--batch", "--list-packets", target], { stdio: ["ignore", "pipe", "pipe"] }).toString();
  if (!/pubkey enc packet/.test(packets) || fs.statSync(target).size < tar.length / 20) throw new Error("encrypted archive check failed");
  fs.chmodSync(target, 0o600);
  fs.rmSync(DIR, { recursive: true, force: true });
  return { file: path.basename(target), bytes: fs.statSync(target).size, sha256: sha256(fs.readFileSync(target)) };
}

async function main() {
  if (!URL_ || !KEY) throw new Error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY are required");
  fs.mkdirSync(path.join(DIR, "tables"), { recursive: true, mode: 0o700 });
  fs.chmodSync(ROOT, 0o700);
  const started = Date.now();
  const db = createClient(URL_, KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const manifest = { kind: "suc-logical-backup", version: 1, excluded: [...EPHEMERAL], withheld: WITHHELD, project: new URL(URL_).hostname.split(".")[0], started_at: new Date(started).toISOString(), source: env.BACKUP_DATABASE_URL ? "backup_reader" : "secret key", missing: [], files: [] };
  let listed = null;
  if (env.BACKUP_DATABASE_URL) listed = await exportDatabase(env.BACKUP_DATABASE_URL, manifest);
  else await exportOverApi(db, manifest);
  if (flag("--storage")) {
    const objects = await mirrorStorage(db, listed);
    manifest.storage = { mirror: "../storage", objects: objects.length, bytes: objects.reduce((n, o) => n + o.bytes, 0) };
    fs.writeFileSync(path.join(DIR, "storage-index.json"), JSON.stringify(objects), { mode: 0o600 });
    manifest.storage.objects = objects;
  }
  manifest.finished_at = new Date().toISOString();
  verify(manifest);
  if (manifest.storage) manifest.storage.objects = manifest.storage.objects.length;
  fs.writeFileSync(path.join(DIR, "manifest.json"), JSON.stringify(manifest, null, 1), { mode: 0o600 });
  // The encrypted copy outside this computer (offsite.mjs). The local backup is good by now: a failure here is
  // reported like any other, but never undoes it.
  let offsite = null;
  let offsiteError = null;
  let expiry = null;
  if (manifest.storage) {
    try { offsite = await pushOffsite(ROOT, DIR, env); } catch (error) { offsiteError = `off-device copy: ${error instanceof Error ? error.message : String(error)}`; }
    // Only once this day's copy is safe; a file due for removal here is in no newer snapshot anyway.
    if (!offsiteError) expiry = expireMirror(ROOT, DIR, env);
  }
  const encrypted = encryptFolder();
  const kept = prune();
  const rows = manifest.files.reduce((n, f) => n + f.rows, 0);
  const bytes = manifest.files.reduce((n, f) => n + f.bytes, 0);
  const seconds = Math.round((Date.now() - started) / 1000);
  const missing = manifest.missing.length ? `${manifest.missing.length} table(s) not readable: ${manifest.missing.join(", ")}` : null;
  const problem = [missing, offsiteError].filter(Boolean).join("; ") || null;
  log(`${problem ? `INCOMPLETE (${problem})` : "OK"} ${path.basename(DIR)} relations=${manifest.files.length} rows=${rows} compressed=${(bytes / 1048576).toFixed(1)}MB${manifest.storage ? ` storage=${manifest.storage.objects} objects ${(manifest.storage.bytes / 1048576).toFixed(1)}MB` : ""} verified=yes encrypted=${encrypted ? "yes" : "no"} offsite=${offsite ? `yes (${offsite.file_count} files, ${(offsite.sent_bytes / 1048576).toFixed(1)}MB sent, ${offsite.seconds}s)` : offsiteError ? "FAILED" : "not set up"}${expiry ? ` deleted-files=${expiry.waiting} kept, ${expiry.due} past 90 days, ${expiry.removed} removed` : ""} seconds=${seconds} kept=${kept}`);
  await recordRun(problem ? "failed" : "succeeded", {
    backup: path.basename(DIR), relations: manifest.files.length, rows, compressed_bytes: bytes,
    storage_objects: manifest.storage?.objects ?? null, storage_bytes: manifest.storage?.bytes ?? null,
    encrypted: Boolean(encrypted), encrypted_sha256: encrypted?.sha256 ?? null, verified: true, seconds, kept, offsite, deleted_files: expiry,
  }, problem);
  if (problem) {
    await alert(problem);
    process.exitCode = 1;
  }
}

async function fail(error) {
  const message = error instanceof Error ? error.message : String(error);
  try { fs.mkdirSync(ROOT, { recursive: true, mode: 0o700 }); } catch { /* reported below */ }
  log(`FAILED ${path.basename(DIR)} ${message}`);
  // Remove a partial run; cleanup must never stop the failure from being recorded and alerted.
  for (const partial of [DIR, `${DIR}.tar.gpg`]) { try { fs.rmSync(partial, { recursive: true, force: true }); } catch { /* nothing to remove */ } }
  await recordRun("failed", { backup: path.basename(DIR) }, message);
  await alert(message);
  releaseLock();
  process.exit(1);
}

let locked = false;
try { locked = takeLock(); } catch (error) { await fail(error); }
if (!locked) {
  log(`SKIPPED ${path.basename(DIR)} another backup run is in progress`);
  process.exit(0);
}
main().then(releaseLock, fail);
