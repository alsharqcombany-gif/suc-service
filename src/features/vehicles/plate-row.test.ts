import { test } from "node:test";
import assert from "node:assert/strict";
import { GLYPH, glyphOf, lookForPlate, type Look } from "./plate-row";

/** A light photo with dark boxes on it: x, y, width, height. */
function photo(boxes: readonly (readonly [number, number, number, number])[], width = 1000, height = 500) {
  const data = new Uint8ClampedArray(width * height).fill(200);
  for (const [left, top, w, h] of boxes) for (let y = top; y < top + h; y += 1) data.fill(30, y * width + left, y * width + left + w);
  return { width, height, data };
}
const LINES = [[100, 50, 800, 6], [100, 250, 800, 6], [100, 444, 800, 6], [100, 50, 6, 400], [500, 50, 6, 400], [894, 50, 6, 400]] as const;
const LOOK: Look = { around: 14, ink: 0.6, soft: 0 };
const plateRows = (image: ReturnType<typeof photo>, look: Look) => lookForPlate(image, look, 3, () => 0).rows;
const row = (top: number, tall: number) => [130, 220, 310, 400, 540, 650, 760].map((left) => [left, top, 40, tall] as const);
const counts = (boxes: Parameters<typeof photo>[0]) => plateRows(photo(boxes), LOOK).map(({ digits, letters, allDigits, allLetters }) => [digits.length, letters.length, allDigits, allLetters]);

test("the lower row of a plate is lifted off it: four digits and three letters", () => {
  assert.deepEqual(counts([...LINES, ...row(100, 100), ...row(300, 104)])[0], [4, 3, true, true]);
});

test("letters may be smaller than the digits, two or one, and far apart (found on real plates, 2027-01-02)", () => {
  const digits = row(300, 104).slice(0, 4);
  assert.deepEqual(counts([...LINES, ...digits, [550, 318, 34, 68], [640, 318, 34, 68], [730, 318, 34, 68]])[0], [4, 3, true, true]);
  assert.deepEqual(counts([...LINES, ...digits, [550, 318, 40, 68], [680, 318, 40, 68]])[0], [4, 2, true, true]);
});

test("a plate of fewer digits is told from one whose digit was missed", () => {
  const letters = [[550, 318, 34, 68], [640, 318, 34, 68], [730, 318, 34, 68]] as const;
  assert.deepEqual(counts([...LINES, [220, 300, 40, 104], [310, 300, 40, 104], ...letters])[0], [2, 3, true, true]);
  // A broken shape stands where the third digit would be.
  assert.equal(counts([...LINES, [220, 300, 40, 104], [310, 300, 40, 104], [400, 330, 40, 50], ...letters])[0][2], false);
  // The photo ends where a digit may be.
  const cut = photo([[0, 300, 20, 104], [110, 300, 40, 104], [200, 300, 40, 104], [290, 300, 40, 104], [450, 318, 34, 68], [540, 318, 34, 68], [630, 318, 34, 68]]);
  assert.equal(plateRows(cut, LOOK)[0].allDigits, false);
});

test("nothing is taken for a plate without digits and letters on one line", () => {
  assert.deepEqual(plateRows(photo([]), LOOK), []);
  assert.deepEqual(counts([...LINES, ...row(300, 104).slice(0, 4)]).filter(([digits, letters]) => Number(digits) + Number(letters) > 4), []);
  assert.deepEqual(counts(row(300, 100).map(([x, y, w, h], index) => [x, y + index * 60 - 180, w, h] as const)), []);
});

test("a shape is set upright, as tall as its picture and in the middle of it", () => {
  // A bar that leans a third of its height to the right.
  const width = 100;
  const isInk = (at: number) => { const [x, y] = [at % width, Math.floor(at / width)]; return y >= 15 && y < 75 && Math.abs(x - 50 + (y - 45) / 3) <= 4; };
  const glyph = glyphOf({ left: 30, right: 70, top: 15, bottom: 74, x: 50, y: 44.5 }, isInk, width, 0, -1 / 3);
  const inked = (x: number) => Array.from({ length: GLYPH.height }, (_, y) => glyph[y * GLYPH.width + x]).filter((part) => part > 0.5).length;
  assert.ok(inked(8) >= GLYPH.height - 1 && inked(9) >= GLYPH.height - 1);
  assert.equal(inked(4) + inked(13), 0);
});
