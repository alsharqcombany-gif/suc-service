import { test } from "node:test";
import assert from "node:assert/strict";
import { likeness, readGlyphs } from "./plate-glyphs";
import { GLYPH, type Glyph } from "./plate-row";

/** A character drawn with "#", nine wide and twelve tall, each point twice as large. */
function drawn(lines: readonly string[]): Glyph {
  return Float32Array.from({ length: GLYPH.width * GLYPH.height }, (_, at) => (lines[Math.floor(at / GLYPH.width / 2)][Math.floor((at % GLYPH.width) / 2)] === "#" ? 1 : 0));
}
const SEVEN = drawn(["..######.", "..######.", "......##.", ".....##..", ".....##..", ".....##..", "....##...", "....##...", "....##...", "...##....", "...##....", "...##...."]);
const T = drawn([".#######.", ".#######.", "...##....", "...##....", "...##....", "...##....", "...##....", "...##....", "...##....", "...##....", "...##....", "...##...."]);
const H = drawn([".##...##.", ".##...##.", ".##...##.", ".##...##.", ".##...##.", ".#######.", ".#######.", ".##...##.", ".##...##.", ".##...##.", ".##...##.", ".##...##."]);

test("each shape is read among the kind that stands there", () => {
  assert.equal(readGlyphs([SEVEN, SEVEN], "digits").text, "77");
  assert.equal(readGlyphs([T, H], "letters").text, "TH");
});

test("what is no character is not guessed, and leaves the whole group unread", () => {
  const stain = drawn(Array.from({ length: 12 }, () => "#########"));
  assert.equal(readGlyphs([SEVEN, stain], "digits").text, "");
  assert.ok(Math.abs(likeness(stain).reduce((sum, share) => sum + share, 0) - 1) < 1e-5);
});
