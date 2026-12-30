import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { mayWriteContent } from "../../lib/supabase/content-writes";
import { AS_TYPED, automaticNames, classifyFailure, collectTexts, detectedLocale, fillNames, groupJobs, guessLocale, inBothLanguages, isTranslatable, needsLookup, normalizeContent, translateWith, type ContentText, type Job } from "./model";

// Automatic translation of what people type (user request 2026-12-27).

test("only words are translated: never plates, codes, numbers, links, emails, keys or stored figures", () => {
  for (const text of ["تغيير زيت المحرك", "Oil change", "तेल बदलें", "تیل کی تبدیلی", "سيارة 1234 متوقفة عند الورشة", "TR-12 delayed", "محضر\nمن سطرين"]) assert.equal(isTranslatable(text), true, text);
  for (const text of ["", " ", "1234", "٤٥٦", "4321 د م ر", "MC-1001", "https://maps.app.goo.gl/abc", "a@b.example", "wallet:in", "oil_change", '{"amount":5}', "[1,2]", "…", "x"]) assert.equal(isTranslatable(text), false, text);
  assert.equal(isTranslatable("ا".repeat(5000)), true);
  assert.equal(isTranslatable("ا".repeat(5001)), false, "longer than one request takes");
});

test("the letters prove a language only when they can", () => {
  assert.equal(guessLocale("تغيير زيت المحرك"), "ar");
  assert.equal(guessLocale("گاڑی کی مرمت"), "ur");
  assert.equal(guessLocale("गाड़ी की मरम्मत"), "hi");
  assert.equal(guessLocale("Change the oil"), null, "Latin letters may be English or Hindi typed in Latin letters");
  assert.equal(guessLocale("پمپ"), null, "letters shared by Urdu and Persian");
  assert.equal(needsLookup("تغيير زيت المحرك", "ar"), false);
  assert.equal(needsLookup("تغيير زيت المحرك", "en"), true);
  assert.equal(needsLookup("Change the oil", "en"), true, "asked once: the server knows whether it is English");
});

test("texts are found anywhere in a page's data, once each, without the app's own words or people's addresses", () => {
  const shared = { title: "تغيير زيت" };
  const data = { props: { cards: [shared, shared, { title: " تغيير زيت\n" }], map: new Map([["a", { note: "بانتظار القطع" }]]), messages: { save: "حفظ" }, notificationsMessages: { title: "الإشعارات" }, state: { kind: "ready", tickets: [{ subject: "الخريطة لا تظهر", state: "مفتوحة" }] }, email: "شخص ما", onClick: () => "دالة", at: new Date(0), next: null as unknown } };
  data.props.next = data;
  assert.deepEqual(collectTexts(data, "en").sort(), ["بانتظار القطع", "تغيير زيت", "الخريطة لا تظهر"].sort());
  assert.deepEqual(collectTexts(data, "ar"), []);
});

test("a missing translation shows the original exactly as typed", () => {
  const dictionary = new Map([["تغيير زيت", "Oil change"]]);
  assert.equal(translateWith(dictionary, " تغيير زيت "), "Oil change");
  assert.equal(translateWith(dictionary, " فحص "), " فحص ");
  const tx = ((text: string | null) => (text === null ? null : translateWith(dictionary, text))) as ContentText;
  assert.equal(inBothLanguages("تغيير زيت", tx), "تغيير زيت Oil change", "searches match both");
  assert.equal(inBothLanguages("فحص", tx), "فحص");
  assert.equal(inBothLanguages(null, AS_TYPED), "");
  assert.equal(normalizeContent("\n أ ب \t"), "أ ب");
});

test("a request to Google holds one language pair and stays within its size", () => {
  const job = (id: number, locale: Job["locale"], source_locale: string | null, source = "نص"): Job => ({ text_id: id, locale, source, source_locale });
  assert.equal(groupJobs([job(1, "en", "ar"), job(2, "hi", "ar"), job(3, "en", "ar"), job(4, "en", null)]).length, 3);
  assert.deepEqual(groupJobs(Array.from({ length: 250 }, (_, id) => job(id, "en", "ar"))).map((group) => group.length), [100, 100, 50]);
  const long = groupJobs(Array.from({ length: 3 }, (_, id) => job(id, "en", "ar", "ا".repeat(4000))));
  assert.deepEqual(long.map((group) => group.length), [1, 1, 1]);
});

test("a refusal of the whole service pauses it; a refused text does not", () => {
  assert.equal(classifyFailure(403, "Daily Limit Exceeded").code, "quota_exceeded");
  assert.equal(classifyFailure(403, "User Rate Limit Exceeded").code, "rate_limited");
  assert.equal(classifyFailure(429, "").code, "rate_limited");
  for (const [status, body] of [[400, "API key not valid. Please pass a valid API key."], [401, ""], [403, "The request is missing a valid API key."]] as const) assert.equal(classifyFailure(status, body).code, "key_refused");
  for (const status of [401, 403, 429]) assert.ok(classifyFailure(status, "").pauseSeconds > 0);
  for (const status of [0, 408, 500, 503]) assert.deepEqual([classifyFailure(status, "").permanent, classifyFailure(status, "").pauseSeconds], [false, 0]);
  assert.equal(classifyFailure(400, "Bad language pair").permanent, true);
  assert.equal(detectedLocale("en-US"), "en");
  assert.equal(detectedLocale("hi-Latn"), "hi-Latn", "Hindi in Latin letters is not what a Hindi reader reads");
  assert.equal(detectedLocale("fa"), "fa");
});

test("a name typed in one language is complete, and the form knows which ones nobody typed", () => {
  const filled = fillNames({ ar: "  غسيل   خارجي ", en: "", hi: undefined });
  assert.deepEqual(filled, { ar: "غسيل خارجي", en: "غسيل خارجي", hi: "غسيل خارجي", ur: "غسيل خارجي" });
  assert.deepEqual([...automaticNames(filled)], ["en", "hi", "ur"]);
  assert.deepEqual([...automaticNames(fillNames({ hi: "बाहरी धुलाई" }))], ["ar", "en", "ur"]);
  assert.deepEqual([...automaticNames({ ar: "غسيل", en: "Wash", hi: "धुलाई", ur: "دھلائی" })], []);
  assert.deepEqual([...automaticNames(null)], []);
});

test("only a request that may save words asks for a translation run", () => {
  const rest = "https://x.supabase.co/rest/v1/";
  assert.equal(mayWriteContent(`${rest}maintenance_cards?id=eq.1`, "PATCH"), true);
  assert.equal(mayWriteContent(`${rest}rpc/chat_group_create`, "POST"), true);
  for (const [path, method] of [["maintenance_cards", "GET"], ["maintenance_cards", undefined], ["location_reports", "POST"], ["translations", "POST"], ["rpc/translation_claim", "POST"], ["rpc/person_next_shift", "POST"], ["maintenance_cards", "DELETE"]] as const) assert.equal(mayWriteContent(rest + path, method), false, path);
  assert.equal(mayWriteContent("https://x.supabase.co/auth/v1/user", "PUT"), false);
});

// ── Nothing new is forgotten ────────────────────────────────────────────────

/** Text columns that are never translated, and why. */
const EXEMPT: Readonly<Record<string, string>> = {
  // Private, or personal data
  personal_notes: "private notes", message_revisions: "earlier versions of private messages", registration_requests: "personal data", supervisor_bank_messages: "bank texts",
  supervisor_bank_links: "bank details", password_recovery_codes: "security", registration_handoffs: "security",
  // The system's own records, never typed by a person
  audit_events: "system record", maintenance_job_runs: "system record", system_metric_snapshots: "system record", system_events: "system record", file_deletions: "system record", terms_versions: "system record", terms_acceptances: "system record", terms_enforcement: "system settings", offline_operations: "system record", purged_images: "system record",
  retention_settings: "system settings", delay_settings: "system settings", notification_counter_marks: "keys", notification_item_acks: "keys", notification_item_reads: "keys", saved_items: "keys",
  maintenance_photos: "files", support_ticket_attachments: "files", vehicle_fault_photos: "files", worker_work_photos: "files", worker_task_ratings: "keys", conversation_participants: "keys", assigned_task_offers: "keys", tracking_state: "keys",
  report_downloads: "a downloaded report as it was", translation_settings: "translation", translation_sources: "translation", translation_texts: "translation", translations: "translation",
  // Names of people, and codes, in tables whose other columns are translated
  "maintenance_centers.contact_name": "a person's name", "maintenance_centers.contact_phone": "a number", "supervisor_wallet_entries.counterparty": "a name from the bank's text", "supervisor_wallet_entries.message_text": "a bank text",
  "account_status_events.role_from": "a key", "account_status_events.role_to": "a key",
  "vehicles.plate_number": "a plate", "maintenance_centers.technicians": "people's names", "maintenance_cards.technicians": "people's names", "worker_work_reports.car_wash_participants": "people's names", "worker_work_reports.difficulty": "a key", "inventory_items.part_number": "a code", "inventory_items.unit": "a key", "supervisor_wallet_entries.bank_reference": "a code", "supervisor_wallet_entries.dedupe_key": "a key", "vault_transactions.reference": "a code",
};
/** Columns that hold one of the app's own keys, a file or its type. */
const KEY_COLUMN = /^(status|state|kind|action|type|region|category|priority|stage|level|scope|period|aggregate|resolution|direction|origin_kind|event|key|phase|entity_type|task_type|fault_type|fault_action|traveler_role|purpose|close_reason|transport_by|fuel_level|zone_type|reversed_kind|appealed_status|hold_reason|hold_resume_stage|from_stage|to_stage|last_location_error|image_path|.*_path|path|.*content_type|attachment_kind)$/;
/** The same names where they do hold words, or keys under a name that usually holds words. */
const WORDS = new Set(["vault_transactions.purpose"]);
const KEYS = new Set(["card_extension_requests.reason", "supervisor_wallet_entries.origin"]);

test("every text column of the database is translated or has a reason not to be", () => {
  const folder = join(process.cwd(), "supabase", "migrations");
  const sql = readdirSync(folder).filter((name) => name.endsWith(".sql")).sort().map((name) => readFileSync(join(folder, name), "utf8").replace(/--[^\n]*/g, "")).join("\n");
  const registered = new Set<string>();
  for (const [, table, columns] of sql.matchAll(/\(\s*'([a-z_]+)',\s*ARRAY\[([^\]]+)\]/g)) for (const [, column] of columns.matchAll(/'([a-z_]+)'/g)) registered.add(`${table}.${column}`);
  const dropped = new Set([...sql.matchAll(/ALTER TABLE (?:IF EXISTS )?(?:ONLY )?public\.([a-z_]+)[^;]*?DROP COLUMN (?:IF EXISTS )?([a-z_]+)/gi)].map(([, table, column]) => `${table}.${column}`));
  const gone = new Set([...sql.matchAll(/DROP TABLE (?:IF EXISTS )?public\.([a-z_]+)/gi)].map(([, table]) => table));
  const columns = new Set<string>();
  for (const [, table, body] of sql.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?public\.([a-z_]+)\s*\(([\s\S]*?)\n\s*\)\s*;/gi)) for (const [, column] of body.matchAll(/^\s*"?([a-z_]+)"?\s+(?:text|varchar|character varying)\b/gim)) columns.add(`${table}.${column}`);
  for (const [, table, body] of sql.matchAll(/ALTER TABLE (?:IF EXISTS )?(?:ONLY )?public\.([a-z_]+)([^;]*);/gi)) for (const [, column] of body.matchAll(/ADD COLUMN (?:IF NOT EXISTS )?([a-z_]+)\s+(?:text|varchar|character varying)\b/gi)) columns.add(`${table}.${column}`);
  assert.ok(columns.size > 120 && registered.size > 50, `the migrations were read (${columns.size} text columns, ${registered.size} translated)`);
  const forgotten = [...columns].filter((name) => {
    const [table, column] = name.split(".");
    if (registered.has(name) || dropped.has(name) || gone.has(table) || EXEMPT[table] || EXEMPT[name] || KEYS.has(name)) return false;
    return WORDS.has(name) || !KEY_COLUMN.test(column);
  });
  assert.deepEqual(forgotten, [], "add each to translation_register() in its migration, or to EXEMPT here with the reason");
});
