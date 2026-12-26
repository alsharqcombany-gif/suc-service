import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { foldSearchText } from "../../lib/search-text";
import { COUNTRY_CODES, countryChoices, isCountryCode, nationalityLabel } from "./countries";

test("every country is listed once, has a flag, and has a name in each language", () => {
  assert.equal(COUNTRY_CODES.length, 197);
  assert.equal(new Set(COUNTRY_CODES).size, 197);
  for (const code of COUNTRY_CODES) assert.ok(existsSync(path.join(process.cwd(), "public", "flags", `${code}.svg`)), code);
  for (const locale of ["ar", "en", "hi", "ur"] as const) {
    const choices = countryChoices(locale);
    assert.equal(choices[0].id, "SA");
    assert.equal(new Set(choices.map((choice) => choice.label)).size, 197);
    for (const { id, label } of choices) assert.notEqual(label, id);
  }
});

test("a saved nationality is named in the reader's language; older typed text stays as it was", () => {
  assert.equal(nationalityLabel("EG", "ar"), "مصر");
  assert.equal(nationalityLabel("EG", "en"), "Egypt");
  assert.equal(nationalityLabel("PS", "ar"), "فلسطين");
  assert.equal(nationalityLabel("سعودي", "ar"), "سعودي");
  assert.ok(!isCountryCode("eg") && !isCountryCode("") && !isCountryCode("ZZ"));
});

test("search ignores case and the Arabic spellings people mix", () => {
  assert.ok(foldSearchText("المملكة العربية السعودية").includes(foldSearchText("السعوديه")));
  assert.ok(foldSearchText("الأردن").includes(foldSearchText("الاردن")));
  assert.ok(foldSearchText("Côte d’Ivoire").includes(foldSearchText("COTE")));
});
