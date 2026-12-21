import assert from "node:assert/strict";
import { test } from "node:test";
import { formatPlate, formatPlateLetters, parsePlate, plateDigits, plateKey } from "./plate";

test("plates are stored digits first, with Arabic letters spaced", () => {
  assert.equal(formatPlate("4321", "دمر"), "4321 د م ر");
  assert.equal(formatPlate("5530", "ك ه ع"), "5530 ك هـ ع");
  assert.equal(formatPlate("4321", "dmr"), "4321 DMR");
  assert.equal(formatPlateLetters("أ ب ج"), "ا ب ج");
});

test("a formatted plate is unchanged when parsed and formatted again", () => {
  for (const plate of ["4321 د م ر", "5530 ك هـ ع", "7000 ى س ا", "4321 DMR"]) {
    const parts = parsePlate(plate);
    assert.ok(parts);
    assert.equal(formatPlate(parts.digits, parts.letters), plate);
  }
});

test("every spelling of one plate has the same key", () => {
  for (const same of ["دمر 4321", "د م ر 4321", "٤٣٢١ د م ر", "4321دمر", " 4321  د م ر "]) assert.equal(plateKey(same), plateKey("4321 د م ر"));
  assert.equal(plateKey("abc 1234"), plateKey("1234 A B C"));
  assert.notEqual(plateKey("4321 د م ر"), plateKey("4321 ر م د"));
  assert.notEqual(plateKey("321 د م ر"), plateKey("4321 د م ر"));
});

test("text that is not one group of digits and letters is not a plate, and compares as text", () => {
  for (const other of ["", "4321", "دمر", "E2E 9999", "12345 ABC"]) assert.equal(parsePlate(other), null);
  assert.equal(plateKey(" e2e  9999 "), "E2E 9999");
});

test("digits accept Arabic and Persian numerals", () => {
  assert.equal(plateDigits("٤٣٢١"), "4321");
  assert.equal(plateDigits("۴۳۲۱ د"), "4321");
});
