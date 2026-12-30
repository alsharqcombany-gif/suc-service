import { test } from "node:test";
import assert from "node:assert/strict";
import { faultCategoryName, faultErrorOf, isFaultAction, isFaultLevel, parseFaultCategoryNames, parseFaultDescription, sortFaultCategories, sortFaultReports } from "./model";

// Fault reports «اكتشاف عطل» (user decisions 2026-12-22).

test("category names: at least one language, trimmed and single-spaced, 2–60 characters", () => {
  assert.deepEqual(parseFaultCategoryNames({ ar: "  تسريب   زيت ", en: "Oil leak", hi: "तेल रिसाव", ur: "تیل کا رساؤ" }), {
    ok: true, value: { ar: "تسريب زيت", en: "Oil leak", hi: "तेल रिसाव", ur: "تیل کا رساؤ" },
  });
  assert.deepEqual(parseFaultCategoryNames({ ar: "تسريب", en: "Leak", hi: "रिसाव" }), { ok: true, value: { ar: "تسريب", en: "Leak", hi: "रिसाव", ur: "تسريب" } }, "a missing language is translated automatically");
  assert.deepEqual(parseFaultCategoryNames({ ar: " " }), { ok: false, error: "invalidNames" }, "no language");
  assert.deepEqual(parseFaultCategoryNames({ ar: "ت", en: "Leak", hi: "रिसाव", ur: "رساؤ" }), { ok: false, error: "invalidNames" }, "too short");
  assert.deepEqual(parseFaultCategoryNames(null), { ok: false, error: "invalidNames" });
});

test("levels and task actions are closed lists", () => {
  assert.equal(isFaultLevel("critical"), true);
  assert.equal(isFaultLevel("normal"), true);
  assert.equal(isFaultLevel("urgent"), false);
  assert.equal(isFaultAction("transfer"), true);
  assert.equal(isFaultAction("continue"), true);
  assert.equal(isFaultAction("cancel"), false);
});

test("the reason is required: trimmed, 2–1000 characters, line breaks kept", () => {
  assert.deepEqual(parseFaultDescription("  صوت في الفرامل\nعند التوقف "), { ok: true, value: "صوت في الفرامل\nعند التوقف" });
  assert.deepEqual(parseFaultDescription(" x "), { ok: false, error: "invalidDescription" });
  assert.deepEqual(parseFaultDescription("a".repeat(1001)), { ok: false, error: "invalidDescription" });
  assert.deepEqual(parseFaultDescription(undefined), { ok: false, error: "invalidDescription" });
  assert.deepEqual(parseFaultDescription("", true), { ok: true, value: null }, "a recorded reason needs no text");
  assert.deepEqual(parseFaultDescription("صوت في الفرامل", true), { ok: true, value: null }, "a recording takes the text's place");
});

test("database refusals map to their errors", () => {
  assert.equal(faultErrorOf("suc:already_reported"), "alreadyReported");
  assert.equal(faultErrorOf("ERROR: suc:on_hold"), "onHold");
  assert.equal(faultErrorOf("suc:no_vehicle"), "noVehicle");
  assert.equal(faultErrorOf("suc:category"), "invalidCategory");
  assert.equal(faultErrorOf("suc:too_many_photos"), "tooManyPhotos");
  assert.equal(faultErrorOf("duplicate key"), null);
  assert.equal(faultErrorOf(undefined), null);
});

test("names fall back to Arabic; critical reports first, then newest", () => {
  assert.equal(faultCategoryName({ ar: "فرامل" }, "en"), "فرامل");
  assert.equal(faultCategoryName(null, "ar"), "—");
  const names = (ar: string) => ({ ar, en: ar, hi: ar, ur: ar });
  assert.deepEqual(sortFaultCategories([{ names: names("ب"), hidden: true }, { names: names("ج"), hidden: false }, { names: names("أ"), hidden: false }], "ar").map((c) => c.names.ar), ["أ", "ج", "ب"]);
  const reports = [
    { id: "old-normal", level: "normal" as const, createdAt: "2026-12-22T08:00:00Z" },
    { id: "new-normal", level: "normal" as const, createdAt: "2026-12-22T10:00:00Z" },
    { id: "old-critical", level: "critical" as const, createdAt: "2026-12-22T07:00:00Z" },
  ];
  assert.deepEqual(sortFaultReports(reports).map((r) => r.id), ["old-critical", "new-normal", "old-normal"]);
});
