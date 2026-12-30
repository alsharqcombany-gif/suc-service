import assert from "node:assert/strict";
import { test } from "node:test";
import { caretAfterDialCode, formatPhone, isCompleteSaudiPhone, keepDialCode, matchesPhone } from "./phone";

test("a Saudi number always shows with +966, however it was written", () => {
  for (const value of ["0556998547", "556998547", "966556998547", "00966556998547", "+966556998547", "+966 55 699 8547", " 055-699-8547 ", "+9660556998547", "9660556998547", "009660556998547"]) {
    assert.equal(formatPhone(value), "+966556998547", value);
  }
  for (const value of ["0112345678", "011 234 5678", "966112345678", "+966112345678", "+9660112345678"]) assert.equal(formatPhone(value), "+966112345678", value);
});

test("other countries keep their code and unknown forms are kept as written", () => {
  assert.equal(formatPhone("01153987654"), "+201153987654");
  assert.equal(formatPhone("+201153987654"), "+201153987654");
  for (const value of ["", "0501", "+966", "123 456"]) assert.equal(formatPhone(value), value);
});

test("an unfinished +966 number is not complete", () => {
  for (const value of ["+966", "+96655123", "+9665569985471"]) assert.equal(isCompleteSaudiPhone(value), false, value);
  for (const value of ["+966556998547", "0556998547", "+966 11 234 5678", "+201153987654"]) assert.equal(isCompleteSaudiPhone(value), true, value);
});

test("a search finds the number in either form", () => {
  for (const query of ["0556998547", "+966 55 699", "055", "٠٥٥٦٩٩"]) assert.equal(matchesPhone(query, "+966556998547"), true, query);
  assert.equal(matchesPhone("0", "+966556998547"), false);
  assert.equal(matchesPhone("Ahmad 55", "+966556998547"), false);
  assert.equal(matchesPhone("055", null), false);
});

test("the number is typed after the country code, never before it", () => {
  for (const at of [0, 1, 3]) assert.equal(caretAfterDialCode("+966", at, at), 4);
  assert.equal(caretAfterDialCode("+966556998547", 0, 0), 4);
  assert.equal(caretAfterDialCode("+966556998547", 7, 7), null);
  assert.equal(caretAfterDialCode("+966", 0, 4), null, "a selection stays");
  assert.equal(caretAfterDialCode("+20100", 0, 0), null);
  assert.equal(caretAfterDialCode("", 0, 0), null);
});

test("erasing one character too many keeps the country code", () => {
  assert.equal(keepDialCode("+966", "+96"), "+966");
  assert.equal(keepDialCode("+9665", "+966"), "+966");
  assert.equal(keepDialCode("+966", ""), "");
  assert.equal(keepDialCode("+96", "+9"), "+9");
});
