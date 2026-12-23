import assert from "node:assert/strict";
import { test } from "node:test";
import { ROLE_KEYS } from "../../lib/roles";
import { cleanQuery, foldText, likePattern, matchesText, parseRecordCode, plateLettersPattern, plateMatches, plateQuery, searchKindsFor } from "./model";

test("the Admin searches every shared kind; inventory stays the Supervisor's", () => {
  assert.deepEqual(searchKindsFor("admin"), ["person", "branch", "vehicle", "card", "trip", "task", "vault", "wallet", "ticket"]);
  for (const role of ROLE_KEYS) assert.equal(searchKindsFor(role).includes("part"), role === "supervisor", role);
});

test("each other role searches only its own work", () => {
  assert.deepEqual(searchKindsFor("followup"), ["vehicle", "card", "workshop", "person", "trip", "ticket"]);
  assert.deepEqual(searchKindsFor("applications"), ["person", "trip", "ticket"]);
  assert.deepEqual(searchKindsFor("supervisor"), ["card", "task", "workshop", "trip", "part", "wallet", "person", "ticket"]);
  assert.deepEqual(searchKindsFor("worker"), ["task", "work", "trip", "person", "ticket"]);
  assert.deepEqual(searchKindsFor("driver"), ["task", "trip", "person", "ticket"]);
  assert.deepEqual(searchKindsFor("carwash"), ["work", "person", "ticket"]);
  assert.deepEqual(searchKindsFor("developer"), ["person", "ticket"]);
  assert.deepEqual(searchKindsFor(null), []);
  for (const role of ROLE_KEYS) if (role !== "admin") for (const kind of ["vault", "branch"] as const) assert.equal(searchKindsFor(role).includes(kind), false, `${role} ${kind}`);
});

test("a query needs two letters or digits and is capped", () => {
  assert.equal(cleanQuery(" a "), null);
  assert.equal(cleanQuery("%_"), null);
  assert.equal(cleanQuery(null), null);
  assert.equal(cleanQuery("  أحمد   علي "), "أحمد علي");
  assert.equal(cleanQuery("x".repeat(200))?.length, 80);
});

test("text matches across Arabic spellings, digits and word order", () => {
  assert.equal(foldText("أُسامة ١٢"), foldText("اسامه 12"));
  assert.ok(matchesText("سكاكا احمد", ["أحمد علي", "فرع سكاكا"]));
  assert.ok(!matchesText("احمد جده", ["أحمد علي", "فرع سكاكا"]));
  assert.ok(!matchesText("د م ر", ["محمد بدر"]));
});

test("a pattern carries no filter syntax", () => {
  for (const typed of ['a",id.neq.0),or(b.eq."', "a%_\\*b", "ab(c),d.e:f\"'"]) assert.match(likePattern(typed), /^[\p{L}\p{M}\p{N}%_]+$/u);
  assert.equal(likePattern("زيت محرك"), "%ز_ت%محر_%");
  assert.equal(likePattern("د م ر"), "%د م ر%");
  // Too few exact letters: kept as typed, or it would match nearly everything.
  assert.equal(likePattern("اي"), "%اي%");
});

test("record numbers with and without their prefix", () => {
  assert.deepEqual(parseRecordCode("mc-1001"), { kind: "card", number: 1001 });
  assert.deepEqual(parseRecordCode("TR ١٢"), { kind: "trip", number: 12 });
  assert.deepEqual(parseRecordCode("VT-7"), { kind: "vault", number: 7 });
  assert.deepEqual(parseRecordCode("SA-7"), { kind: "wallet", number: 7 });
  assert.deepEqual(parseRecordCode("#7"), { kind: null, number: 7 });
  assert.equal(parseRecordCode("0"), null);
  assert.equal(parseRecordCode("12345678901"), null);
  assert.equal(parseRecordCode("MC"), null);
});

test("plates in any spelling or part", () => {
  for (const typed of ["4321 دمر", "د م ر 4321", "٤٣٢١", "432", "دمر"]) {
    const plate = plateQuery(typed);
    assert.ok(plate && plateMatches("4321 د م ر", plate), typed);
  }
  assert.equal(plateQuery("زيت محرك"), null);
  assert.equal(plateLettersPattern("دهر"), "%د%_%ر%");
  assert.ok(!plateMatches("4321 د م ر", { digits: "99", letters: "" }));
});
