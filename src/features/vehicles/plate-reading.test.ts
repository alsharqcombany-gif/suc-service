import { test } from "node:test";
import assert from "node:assert/strict";
import { plateRead, readingOf, vehicleRead, type PlateReading } from "./plate-reading";

const cars = [{ plate: "4321 ا ب ح" }, { plate: "4321 د ر س" }, { plate: "1234 ن ل ك" }, { plate: "7788 DMR" }];
const WHOLE = { allDigits: true, allLetters: true };
const read = (digits: string, letters = ""): PlateReading[] => [readingOf(digits, letters, WHOLE)].filter((reading) => reading !== null);

test("four digits make a reading, and the plate's letters complete it", () => {
  assert.deepEqual(readingOf("4321", "JBA", WHOLE), { digits: "4321", letters: "JBA" });
  // Plates of two letters, and of one.
  assert.deepEqual(readingOf("8785", "HB", WHOLE), { digits: "8785", letters: "HB" });
  // Letters no plate has (C, F, I …), or a letter that may be missing, count as not read.
  assert.deepEqual(readingOf("1234", "CFI", WHOLE), { digits: "1234", letters: "" });
  assert.deepEqual(readingOf("1234", "JB", { allDigits: true, allLetters: false }), { digits: "1234", letters: "" });
  assert.equal(readingOf("12345", "JBA", WHOLE), null);
  assert.equal(readingOf("", "", WHOLE), null);
});

test("fewer digits are a plate only when none can be missing, and with its letters", () => {
  assert.deepEqual(readingOf("666", "KNJ", WHOLE), { digits: "666", letters: "KNJ" });
  assert.equal(readingOf("785", "HB", { allDigits: false, allLetters: true }), null);
  assert.equal(readingOf("666", "", WHOLE), null);
  assert.deepEqual(readingOf("1", "GNG", WHOLE), { digits: "1", letters: "GNG" });
  assert.equal(readingOf("4", "B", WHOLE), null);
  assert.equal(vehicleRead(read("666", "KNJ"), [{ plate: "666 ح ن ك" }, { plate: "1666 ح ن ك" }])?.plate, "666 ح ن ك");
});

test("a vehicle is named only when it is certain", () => {
  // Arabic is read from the right: "ا ب ح" is printed "J B A".
  assert.equal(vehicleRead(read("4321", "JBA"), cars), cars[0]);
  // Two vehicles with these digits and no letters read.
  assert.equal(vehicleRead(read("4321"), cars), null);
  assert.equal(vehicleRead(read("1234"), cars), cars[2]);
  // M is on no Saudi plate: the letters count as not read, and the digits are of one vehicle.
  assert.equal(vehicleRead(read("7788", "DMR"), cars), cars[3]);
  // The letters say it is another vehicle: not one of ours.
  assert.equal(vehicleRead(read("1234", "JBA"), cars), null);
  // Two readings that name two vehicles.
  assert.equal(vehicleRead([...read("4321", "JBA"), ...read("1234", "KLN")], cars), null);
  assert.equal(vehicleRead([], cars), null);
});

test("an unknown plate is offered in Arabic, for the person to check", () => {
  assert.equal(plateRead(read("9876", "JBA")), "9876 ا ب ح");
  assert.equal(plateRead(read("9876")), "");
});

test("a reading that missed a digit gives way to the whole one", () => {
  const known = [{ plate: "805 ا ر و" }, { plate: "4805 ا ر و" }];
  const [part, whole] = [{ digits: "805", letters: "URA" }, { digits: "4805", letters: "URA" }];
  assert.equal(vehicleRead([part, whole], known), known[1]);
  assert.equal(vehicleRead([part], known), known[0]);
  assert.equal(plateRead([part, part, whole]), "4805 ا ر و");
});
