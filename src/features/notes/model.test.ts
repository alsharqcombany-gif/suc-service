import { test } from "node:test";
import assert from "node:assert/strict";
import { NOTE_BODY_MAX, parsePersonalNote } from "./model";

test("a note is trimmed text of 1 to 1000 characters", () => {
  assert.equal(parsePersonalNote("  ملاحظة \r\n ثانية  "), "ملاحظة \n ثانية");
  for (const bad of ["", "   ", null, 5, "x".repeat(NOTE_BODY_MAX + 1)]) assert.equal(parsePersonalNote(bad), null);
  assert.equal(parsePersonalNote("😀".repeat(NOTE_BODY_MAX))?.length, 2 * NOTE_BODY_MAX, "counted in characters, like the database");
});
