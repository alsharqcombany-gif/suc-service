#!/usr/bin/env node
// Restores a backup made by export-data.mjs into a NEW Supabase project (or checks it without writing anything).
//
//   node scripts/backup/restore.mjs --from ~/suc-backups/data-<stamp>                 check only: checksums, counts, files
//   node scripts/backup/restore.mjs --from … --database                               tables and accounts
//   node scripts/backup/restore.mjs --from … --files                                  uploaded files
//
// First apply every file of supabase/migrations to the new project, in order. Then set, in the shell only:
//   RESTORE_DATABASE_URL   the NEW project's database (user postgres, session pooler); RESTORE_DATABASE_CA: its certificate
//   RESTORE_SUPABASE_URL, RESTORE_SECRET_KEY   the NEW project's API (for --files)
// It never writes to the project of .env.local, nor to a database that already has accounts.
// Tables are loaded in one transaction: afterwards every count is compared with the backup and every foreign key is
// checked, and any difference undoes all of it. Passwords are not in the backup: people set new ones.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import pg from "pg";

const args = process.argv.slice(2);
const option = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const sha256 = (buffer) => crypto.createHash("sha256").update(buffer).digest("hex");
const stop = (message) => { throw new Error(message); };
/** Rows per INSERT. */
const BATCH = 1000;
const FREE_COUNTERS = {
  registration_employee_id_seq: "SELECT max(substring(name FROM '^emp([0-9]{4,9})$')::bigint) FROM (SELECT raw_app_meta_data ->> 'username' FROM auth.users UNION ALL SELECT username FROM public.registration_requests) AS taken(name)",
  vault_transaction_number_seq: "SELECT max(number) FROM public.vault_transactions",
  supervisor_wallet_entry_number_seq: "SELECT max(number) FROM public.supervisor_wallet_entries",
};
/** For backups made before 2026-12-23, which did not save the type of a file. */
const TYPES = { jpg: "image/jpeg", png: "image/png", webp: "image/webp", webm: "audio/webm", ogg: "audio/ogg", mp4: "audio/mp4", m4a: "audio/mp4", mp3: "audio/mpeg" };
/** The password chosen in a pending registration is not in the backup: a random value that no password matches takes its place. */
const requestRow = (text) => JSON.stringify({ password_hash: `$2b$12$${crypto.randomBytes(40).toString("hex").slice(0, 53)}`, ...JSON.parse(text) });

function productionRef() {
  const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../.env.local");
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? (fs.existsSync(file) ? /^NEXT_PUBLIC_SUPABASE_URL=["']?([^"'\s]+)/m.exec(fs.readFileSync(file, "utf8"))?.[1] : undefined);
  return url ? new URL(url).hostname.split(".")[0] : stop("NEXT_PUBLIC_SUPABASE_URL is needed to know which project is production");
}

function refuseProduction(target, ...refs) {
  if (refs.some((ref) => ref && target.includes(ref))) stop("refused: the target is the project this backup came from, or the app's own project");
}

function readBackup(dir) {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
  const tables = manifest.files.map((entry) => {
    const body = fs.readFileSync(path.join(dir, entry.file));
    if (sha256(body) !== entry.sha256) stop(`checksum mismatch: ${entry.file}`);
    const rows = zlib.gunzipSync(body).toString("utf8").split("\n").filter(Boolean);
    if (rows.length !== entry.rows) stop(`row count mismatch: ${entry.file}`);
    return { name: entry.table, rows: entry.table === "registration_requests" ? rows.map(requestRow) : rows };
  });
  const index = path.join(dir, "storage-index.json");
  const mirror = path.join(path.dirname(dir), "storage");
  const files = fs.existsSync(index) ? JSON.parse(fs.readFileSync(index, "utf8")) : [];
  let missingFiles = 0;
  for (const file of files) {
    const local = path.join(mirror, file.bucket, file.path);
    if (!fs.existsSync(local)) {
      // An old backup lists photos whose copies have since been removed for good (90 days after the live system deleted them).
      if (args.includes("--missing-files-ok")) { missingFiles += 1; continue; }
      stop(`file missing from the mirror: ${file.bucket}/${file.path} (--missing-files-ok restores without it)`);
    }
    const body = fs.readFileSync(local);
    if (body.length !== file.bytes || (file.sha256 && sha256(body) !== file.sha256)) stop(`file changed in the mirror: ${file.bucket}/${file.path}`);
  }
  return { manifest, tables, files: missingFiles ? files.filter((file) => fs.existsSync(path.join(mirror, file.bucket, file.path))) : files, mirror, missingFiles };
}

async function restoreDatabase({ manifest, tables }) {
  const url = process.env.RESTORE_DATABASE_URL ?? stop("RESTORE_DATABASE_URL is not set");
  refuseProduction(url, productionRef(), manifest.project);
  const ca = process.env.RESTORE_DATABASE_CA;
  const client = new pg.Client({ connectionString: url, ssl: /@(localhost|127\.0\.0\.1)[:/]/.test(url) ? false : { rejectUnauthorized: true, ca: ca ? fs.readFileSync(ca, "utf8") : undefined } });
  await client.connect();
  const id = (name) => name.split(".").map((part) => client.escapeIdentifier(part)).join(".");
  try {
    await client.query("BEGIN");
    if ((await client.query("SELECT EXISTS (SELECT 1 FROM auth.users) AS used")).rows[0].used) stop("refused: the target database already has accounts");
    const live = await client.query("SELECT c.relname FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')");
    const known = new Set(live.rows.map((row) => row.relname));
    // Views of an API backup are not data; anything else the target lacks means its migrations are not complete.
    const views = new Set((await client.query("SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('v', 'm')")).rows.map((row) => row.relname));
    const wanted = tables.filter((table) => !views.has(table.name)).map((table) => ({ ...table, target: table.name.startsWith("auth.") ? table.name : `public.${table.name}` }));
    const absent = wanted.filter((table) => !table.name.startsWith("auth.") && !known.has(table.name));
    if (absent.length) stop(`apply the migrations first; missing: ${absent.map((table) => table.name).join(", ")}`);

    // Triggers and foreign keys rest while loading (rows were valid when saved); the keys are checked below.
    await client.query("SET LOCAL session_replication_role = replica");
    const ours = wanted.filter((table) => !table.name.startsWith("auth."));
    // Rows the migrations themselves put in (defaults) are replaced by the saved ones.
    for (const table of ours) await client.query(`DELETE FROM ${id(table.target)}`);
    for (const table of wanted) {
      if (table.rows.length === 0) continue;
      const saved = Object.keys(JSON.parse(table.name === "auth.users" ? accountRow(table.rows[0]) : table.rows[0])).filter((column) => table.name !== "auth.users" || !EMPTY.includes(column));
      const columns = (await client.query("SELECT attname FROM pg_attribute WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped AND attgenerated = ''", [id(table.target)])).rows.map((row) => row.attname);
      const list = columns.filter((column) => saved.includes(column)).map((column) => client.escapeIdentifier(column)).join(", ");
      for (let from = 0; from < table.rows.length; from += BATCH) {
        let rows = table.rows.slice(from, from + BATCH);
        if (table.name === "auth.users") rows = rows.map(accountRow);
        await client.query(`INSERT INTO ${id(table.target)} (${accountColumns(table.name, list)}) OVERRIDING SYSTEM VALUE
          SELECT ${accountColumns(table.name, list)} FROM jsonb_populate_recordset(NULL::${id(table.target)}, $1::jsonb)`, [`[${rows.join(",")}]`]);
      }
    }
    // Numbering goes on after the highest saved number.
    const sequences = await client.query(`SELECT s.oid::regclass::text AS sequence, d.refobjid::regclass::text AS tab, a.attname AS col FROM pg_class s
      JOIN pg_depend d ON d.objid = s.oid AND d.deptype IN ('a', 'i') AND d.classid = 'pg_class'::regclass AND d.refobjsubid > 0
      JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
      WHERE s.relkind = 'S' AND s.relnamespace = 'public'::regnamespace`);
    for (const { sequence, tab, col } of sequences.rows) {
      await client.query(`SELECT setval($1::regclass, greatest(max(${client.escapeIdentifier(col)}), (SELECT last_value FROM ${sequence}))) FROM ${tab}`, [sequence]);
    }
    // Counters that belong to no column: their saved position, or (a backup made with the secret key) the highest number in use.
    for (const [name, highest] of Object.entries(FREE_COUNTERS)) await client.query(`SELECT setval($1::regclass, n) FROM (${highest}) AS used(n) WHERE n IS NOT NULL`, [`public.${name}`]);
    for (const [name, last] of Object.entries(manifest.sequences ?? {})) {
      await client.query(`SELECT setval($1::regclass, greatest($2::bigint, (SELECT last_value FROM public.${client.escapeIdentifier(name)})))`, [id(`public.${name}`), last]);
    }
    await client.query("SET LOCAL session_replication_role = origin");

    for (const table of wanted) {
      const { n } = (await client.query(`SELECT count(*)::int AS n FROM ${id(table.target)}`)).rows[0];
      if (n !== table.rows.length) stop(`${table.name}: ${n} rows restored, ${table.rows.length} in the backup`);
    }
    const keys = await client.query(`SELECT k.conname, k.conrelid::regclass::text AS child, k.confrelid::regclass::text AS parent,
        (SELECT string_agg(format('c.%I = p.%I', a.attname, b.attname), ' AND ') FROM unnest(k.conkey, k.confkey) AS u(x, y)
           JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = u.x JOIN pg_attribute b ON b.attrelid = k.confrelid AND b.attnum = u.y) AS same,
        (SELECT string_agg(format('c.%I IS NOT NULL', a.attname), ' AND ') FROM unnest(k.conkey) x JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = x) AS filled
      FROM pg_constraint k WHERE k.contype = 'f' AND k.connamespace = 'public'::regnamespace`);
    const broken = [];
    for (const key of keys.rows) {
      const { n } = (await client.query(`SELECT count(*)::int AS n FROM ${key.child} c WHERE ${key.filled} AND NOT EXISTS (SELECT 1 FROM ${key.parent} p WHERE ${key.same})`)).rows[0];
      if (n) broken.push(`${key.child}.${key.conname} (${n})`);
    }
    if (broken.length) stop(`rows refer to missing rows: ${broken.join(", ")}`);
    await client.query("COMMIT");
    console.log(`database restored: ${wanted.length} tables, ${wanted.reduce((n, table) => n + table.rows.length, 0)} rows, ${keys.rows.length} foreign keys checked`);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

/** Supabase Auth cannot read an account whose token fields are NULL: they are filled in empty, and no password works. */
const EMPTY = ["encrypted_password", "confirmation_token", "recovery_token", "email_change", "email_change_token_new", "email_change_token_current", "phone_change", "phone_change_token", "reauthentication_token"];
const accountColumns = (table, list) => (table === "auth.users" ? `${list}, ${EMPTY.join(", ")}` : list);
function accountRow(text) {
  const row = JSON.parse(text);
  // The API export names these two differently, leaves out the fixed values, and writes no phone or e-mail as an empty text.
  const saved = "app_metadata" in row ? { ...row, raw_app_meta_data: row.app_metadata, raw_user_meta_data: row.user_metadata, phone: row.phone || null, email: row.email || null } : row;
  return JSON.stringify({ instance_id: "00000000-0000-0000-0000-000000000000", aud: "authenticated", role: "authenticated", is_sso_user: false, is_anonymous: false, ...saved, ...Object.fromEntries(EMPTY.map((name) => [name, ""])) });
}

async function restoreFiles({ manifest, files, mirror }) {
  const url = process.env.RESTORE_SUPABASE_URL ?? stop("RESTORE_SUPABASE_URL is not set");
  refuseProduction(url, productionRef(), manifest.project);
  const client = createClient(url, process.env.RESTORE_SECRET_KEY ?? stop("RESTORE_SECRET_KEY is not set"), { auth: { persistSession: false, autoRefreshToken: false } });
  let next = 0;
  let already = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (next < files.length) {
      const file = files[next++];
      const { error } = await client.storage.from(file.bucket).upload(file.path, fs.readFileSync(path.join(mirror, file.bucket, file.path)), { contentType: file.type ?? TYPES[file.path.split(".").pop()], upsert: false });
      // A second run goes on where the first one stopped.
      if (error && /exists|Duplicate/i.test(error.message)) already += 1;
      else if (error) stop(`upload ${file.bucket}/${file.path}: ${error.message}`);
    }
  }));
  console.log(`files restored: ${files.length - already} uploaded, ${already} already there`);
}

async function main() {
  const dir = path.resolve((option("--from") ?? stop("--from <backup folder> is required")).replace(/^~/, os.homedir()));
  const backup = readBackup(dir);
  const missing = backup.manifest.missing ?? [];
  console.log(`backup verified: ${backup.tables.length} tables, ${backup.tables.reduce((n, table) => n + table.rows.length, 0)} rows, ${backup.files.length} files${backup.missingFiles ? `; ${backup.missingFiles} files no longer kept` : ""}${missing.length ? `; NOT in it: ${missing.join(", ")}` : ""}`);
  if (args.includes("--database")) await restoreDatabase(backup);
  if (args.includes("--files")) await restoreFiles(backup);
}
main().catch((error) => { console.error(`FAILED ${error.message}`); process.exit(1); });
