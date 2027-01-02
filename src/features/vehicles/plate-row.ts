import type { GrayImage } from "@/features/id-scan/quality";
import { PLATE_DIGITS, PLATE_LETTERS_MAX } from "./plate";

/**
 * Finds the Latin row of a Saudi plate on a photo (2027-01-02): one to four digits and then, after a space, one to three
 * letters on the same line. Real plates differ: the letters are as tall as the digits on the long plate and two thirds of them on
 * the square one, which also has the letters far apart when there are two; the long one may have "KSA" between
 * the digits and the letters. The shapes are lifted off the photo one by one, set upright and read each by itself
 * (`plate-glyphs.ts`). Pure, so it can be tested.
 */

/** The size every shape is redrawn in to be read. */
export const GLYPH = { width: 18, height: 24 } as const;
/** One shape, upright: how much of each of its 18 × 24 parts is ink (0–1), line by line. */
export type Glyph = Float32Array;
/** Smaller shapes cannot be read. */
const SHAPE_MIN = 11;
/** More shapes than this is a busy background: the largest are looked at. */
const SHAPES_LOOKED_AT = 500;

type Shape = Readonly<{ label: number; left: number; top: number; right: number; bottom: number; width: number; height: number; x: number; y: number }>;
type Row = Readonly<{ digits: readonly Shape[]; letters: readonly Shape[]; slope: number; /** How far an upright line moves to the side for each step down. */ lean: number; /** Nothing else stands where another digit, or letter, would be. */ allDigits: boolean; allLetters: boolean }>;
type Inked = Readonly<{ dark: Uint8Array; labels: Int32Array; width: number; height: number }>;
export type PlateRow = Readonly<{ digits: readonly Glyph[]; letters: readonly Glyph[]; allDigits: boolean; allLetters: boolean }>;

/** One way to look at a photo. */
export type Look = Readonly<{ /** Each point is compared with this part of the photo's width around it. */ around: number; /** Ink is darker than the light around it by this many times the contrast there, so a pale or a dark photo is read like another. */ ink: number; /** Points averaged each way first: it closes what light and dirt broke. */ soft: number }>;

/** Less contrast than this is a plain surface (of 255). */
const CONTRAST_MIN = 5;

/** The sums of every rectangle from the corner, so that the light of any part is known at once. */
function sumsOf(data: ArrayLike<number>, width: number, height: number, squares = false): Float64Array {
  const sums = new Float64Array((width + 1) * (height + 1));
  for (let y = 0; y < height; y += 1) {
    let line = 0;
    for (let x = 0; x < width; x += 1) {
      const tone = data[y * width + x];
      line += squares ? tone * tone : tone;
      sums[(y + 1) * (width + 1) + x + 1] = sums[y * (width + 1) + x + 1] + line;
    }
  }
  return sums;
}

/** Dark pixels, each compared with the light around it, so a shadow over half of the plate does no harm. */
function darkPixels({ width, height, data: photo }: GrayImage, { around, ink, soft }: Look): Uint8Array {
  const first = sumsOf(photo, width, height);
  let [data, sums]: [ArrayLike<number>, Float64Array] = [photo, first];
  if (soft > 0) {
    const even = new Float32Array(width * height);
    for (let y = 0; y < height; y += 1) {
      const [top, bottom] = [Math.max(0, y - soft), Math.min(height, y + soft + 1)];
      for (let x = 0; x < width; x += 1) {
        const [left, right] = [Math.max(0, x - soft), Math.min(width, x + soft + 1)];
        even[y * width + x] = (first[bottom * (width + 1) + right] - first[top * (width + 1) + right] - first[bottom * (width + 1) + left] + first[top * (width + 1) + left]) / ((bottom - top) * (right - left));
      }
    }
    [data, sums] = [even, sumsOf(even, width, height)];
  }
  const squares = sumsOf(data, width, height, true);
  const dark = new Uint8Array(width * height);
  const reach = Math.max(6, Math.round(width / around));
  for (let y = 0; y < height; y += 1) {
    const [top, bottom] = [Math.max(0, y - reach) * (width + 1), Math.min(height, y + reach + 1) * (width + 1)];
    const lines = (bottom - top) / (width + 1);
    for (let x = 0; x < width; x += 1) {
      const [left, right] = [Math.max(0, x - reach), Math.min(width, x + reach + 1)];
      const points = lines * (right - left);
      const light = (sums[bottom + right] - sums[top + right] - sums[bottom + left] + sums[top + left]) / points;
      const below = light - data[y * width + x];
      if (below < CONTRAST_MIN * ink) continue;
      const contrast = Math.sqrt(Math.max(0, (squares[bottom + right] - squares[top + right] - squares[bottom + left] + squares[top + left]) / points - light * light));
      if (contrast >= CONTRAST_MIN && below > contrast * ink) dark[y * width + x] = 1;
    }
  }
  return dark;
}

/** Each group of touching dark pixels, numbered in `labels` from 1, that may be a digit or a letter. */
function shapesOf(dark: Uint8Array, width: number, height: number): { labels: Int32Array; shapes: Shape[] } {
  const labels = new Int32Array(width * height);
  const stack = new Int32Array(width * height);
  const shapes: Shape[] = [];
  let label = 0;
  for (let start = 0; start < dark.length; start += 1) {
    if (!dark[start] || labels[start]) continue;
    label += 1;
    labels[start] = label;
    stack[0] = start;
    let [left, top, right, bottom] = [width, height, 0, 0];
    let ink = 0;
    for (let size = 1; size > 0;) {
      size -= 1;
      ink += 1;
      const at = stack[size];
      const [x, y] = [at % width, Math.floor(at / width)];
      left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
      for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
        const [nx, ny] = [x + dx, y + dy];
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const next = ny * width + nx;
        if (dark[next] && !labels[next]) { labels[next] = label; stack[size] = next; size += 1; }
      }
    }
    const [w, h] = [right - left + 1, bottom - top + 1];
    const cut = left === 0 || top === 0 || right === width - 1 || bottom === height - 1;
    // A disc or a screw is filled; a digit or a letter is made of strokes.
    const solid = w > h * 0.7 && ink > w * h * 0.72;
    if (!cut && !solid && h >= SHAPE_MIN && h <= height * 0.5 && w <= h * 1.35 && w >= h * 0.08) shapes.push({ label, left, top, right, bottom, width: w, height: h, x: (left + right) / 2, y: (top + bottom) / 2 });
  }
  return { labels, shapes: shapes.sort((a, b) => b.height - a.height).slice(0, SHAPES_LOOKED_AT) };
}

const middle = (values: readonly number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

const tallOf = (shapes: readonly Shape[]) => middle(shapes.map((shape) => shape.height));

/** A longer row of shapes is no plate: a grille, a fence. */
const RUN_MAX = 12;

/** Shapes of one height, side by side on one line, with at most `widest` heights between them. */
function longRunsOf(shapes: readonly Shape[], widest: number): Shape[][] {
  const byX = [...shapes].sort((a, b) => a.x - b.x);
  const next = new Map<Shape, Shape>();
  const has = new Set<Shape>();
  for (const from of byX) {
    let best: Shape | null = null;
    for (const to of byX) {
      if (to.x <= from.x || to === from) continue;
      const gap = to.left - from.right;
      if (gap > from.height * widest) continue;
      if (gap < -from.height * 0.12 || Math.abs(to.height - from.height) > from.height * 0.17) continue;
      if (Math.abs(to.y - from.y) > (to.x - from.x) * 0.4 + from.height * 0.05) continue;
      if (!best || to.left < best.left) best = to;
    }
    if (best && !has.has(best)) { next.set(from, best); has.add(best); }
  }
  const runs: Shape[][] = [];
  for (const first of byX) {
    if (has.has(first)) continue;
    const run = [first];
    for (let at = next.get(first); at; at = next.get(at)) run.push(at);
    runs.push(run);
  }
  return runs.filter((run) => run.length <= RUN_MAX);
}

/** The same, at most `most` in each. */
function runsOf(shapes: readonly Shape[], most: number, widest: number): Shape[][] {
  // Something at one end of a longer run may not belong to it.
  return longRunsOf(shapes, widest).flatMap((run) => (run.length <= most ? [run] : Array.from({ length: run.length - most + 1 }, (_, at) => run.slice(at, at + most))));
}

/** How the shapes lean when the plate is seen from the side: the lean at which they are narrowest together. */
function leanOf(shapes: readonly Shape[], { labels, width }: Inked): number {
  let best = { lean: 0, size: Infinity };
  const edges = shapes.map((shape) => {
    const lines: [number, number, number][] = [];
    for (let y = shape.top; y <= shape.bottom; y += 1) {
      let [from, to] = [-1, -1];
      for (let x = shape.left; x <= shape.right; x += 1) if (labels[y * width + x] === shape.label) { if (from < 0) from = x; to = x; }
      if (from >= 0) lines.push([y - shape.y, from, to]);
    }
    return lines;
  });
  for (let step = -12; step <= 12; step += 1) {
    const lean = step * 0.05;
    let size = Math.abs(lean) * 0.5;
    edges.forEach((lines, at) => {
      let [left, right] = [Infinity, -Infinity];
      for (const [y, from, to] of lines) { left = Math.min(left, from - lean * y); right = Math.max(right, to - lean * y); }
      size += (right - left) / shapes[at].height;
    });
    if (size < best.size - 1e-6) best = { lean, size };
  }
  return best.lean;
}

/** Whether something stands in this part of the row: ink that is not the plate's own dividing line. */
function inkBetween({ dark, labels, width, height }: Inked, own: ReadonlySet<number>, from: number, to: number, at: Shape, slope: number, lean: number, outward: 1 | -1): boolean {
  const reach = Math.round(at.height * 0.5);
  const over = Math.round(at.height * 0.2);
  let inked = 0;
  const [start, end] = outward === 1 ? [Math.ceil(from), Math.floor(to)] : [Math.floor(to), Math.ceil(from)];
  for (let x = start; outward === 1 ? x <= end : x >= end; x += outward) {
    // The photo ends here: a part of the plate may be missing.
    if (x < 1 || x >= width - 1) return true;
    const middleY = Math.round(at.y + slope * (x - at.x));
    let [ink, inside, outside] = [0, 0, 0];
    for (let y = middleY - reach - over; y <= middleY + reach + over; y += 1) {
      const px = Math.round(x + lean * (y - middleY));
      if (y < 0 || y >= height || px < 1 || px >= width - 1) continue;
      const row = y * width + px;
      // The dividing line is thin and never quite as the characters lean: one point to each side counts as it.
      if (own.has(labels[row]) || (!dark[row - 1] && !dark[row] && !dark[row + 1])) continue;
      if (Math.abs(y - middleY) > reach) outside += 1;
      else { inside += 1; if (dark[row] && Math.abs(y - middleY) <= reach * 0.76) ink += 1; }
    }
    // A line runs past the row, above or below.
    if (outside >= over * 1.3 && inside >= reach * 1.3) return inked > at.height ** 2 * 0.07;
    inked += ink;
  }
  return inked > at.height ** 2 * 0.07;
}

/** The digits and the letters that stand as on a plate, or null. */
function rowOf(digits: readonly Shape[], letters: readonly Shape[], shapes: readonly Shape[], image: Inked): Row | null {
  const [tall, small] = [tallOf(digits), tallOf(letters)];
  if (small < tall * 0.52 || small > tall * 1.14) return null;
  const [lastDigit, firstLetter, lastLetter] = [digits[digits.length - 1], letters[0], letters[letters.length - 1]];
  const gap = firstLetter.left - lastDigit.right;
  if (gap < tall * 0.1 || gap > tall * 5.2) return null;
  const slope = (lastLetter.y - digits[0].y) / (lastLetter.x - digits[0].x);
  if (Math.abs(slope) > 0.4) return null;
  // Both on one line.
  if ([...digits, ...letters].some((shape) => Math.abs(shape.y - digits[0].y - slope * (shape.x - digits[0].x)) > tall * 0.16)) return null;
  const lean = leanOf([...digits, ...letters], image);
  const own = new Set([...digits, ...letters].map((shape) => shape.label));
  // The plate's own line is upright when the characters only seem to lean: a digit that was missed is seen both ways.
  const something = (from: number, to: number, at: Shape, outward: 1 | -1) => [lean, 0].every((way) => inkBetween(image, own, from, to, at, slope, way, outward));
  const free = (of: readonly Shape[]) => of.slice(1).every((shape, at) => shape.left - of[at].right < of[at].height * 0.5 || !something(of[at].right + 2, shape.left - 2, of[at], 1));
  // A wider step between two digits: one of them was not seen.
  const steps = digits.slice(1).map((shape, at) => shape.x - digits[at].x);
  const even = Math.max(...steps) < Math.min(...steps) * 1.6;
  const first = digits[0];
  // The Arabic digit over a missed one is seen even when the missed one touches the plate's edge.
  const step = steps.length > 0 ? Math.min(...steps) : tall * 0.8;
  const aboveMissed = shapes.some((shape) => {
    const up = first.y + slope * (shape.x - first.x) - shape.y;
    // Over it, whichever way the plate is turned or seen from the side.
    return [0, lean, -slope, slope].every((way) => { const across = first.x - shape.x - way * up; return across > step * 0.6 && across < step * 1.4; }) && up > tall * 0.8 && up < tall * 1.9 && shape.height > tall * 0.45 && shape.height < tall * 1.3;
  });
  const allDigits = (digits.length < 3 || even) && free(digits) && (digits.length === PLATE_DIGITS || (!aboveMissed
    && !something(first.left - tall * 1.3, first.left - tall * 0.08, first, -1)
    && !something(lastDigit.right + tall * 0.08, Math.min(lastDigit.right + tall * 1.3, firstLetter.left - 2), lastDigit, 1)));
  const allLetters = free(letters) && (letters.length === PLATE_LETTERS_MAX || (!something(Math.max(firstLetter.left - small * 1.8, lastDigit.right + 2), firstLetter.left - small * 0.08, firstLetter, -1) && !something(lastLetter.right + small * 0.08, lastLetter.right + small * 1.8, lastLetter, 1)));
  return { digits, letters, slope, lean, allDigits, allLetters };
}

/** Whether another row stands right under this one: then it is the Arabic row. */
function hasRowBelow({ digits, letters, slope }: Row, shapes: readonly Shape[]): boolean {
  const tall = tallOf(digits);
  const [left, right] = [digits[0].left - tall * 0.3, letters[letters.length - 1].right + tall * 0.3];
  const under = shapes.filter((shape) => {
    const down = shape.y - digits[0].y - slope * (shape.x - digits[0].x);
    return shape.x > left && shape.x < right && down > tall * 0.8 && down < tall * 2.1 && shape.height > tall * 0.5 && shape.height < tall * 1.5;
  });
  return under.length >= Math.max(2, (digits.length + letters.length) / 2);
}

/** The rows that may be a plate's Latin row, the likeliest first. */
function rowsOf(shapes: readonly Shape[], image: Inked): Row[] {
  const found = new Map<string, Row>();
  const add = (digits: readonly Shape[], letters: readonly Shape[]) => {
    const row = rowOf(digits, letters, shapes, image);
    if (row && !hasRowBelow(row, shapes)) found.set([...digits, ...letters].map((shape) => shape.label).join(), row);
  };
  const digitRuns = runsOf(shapes, PLATE_DIGITS, 1.35);
  const letterRuns = runsOf(shapes, PLATE_LETTERS_MAX, 1.9);
  for (const digits of digitRuns) for (const letters of letterRuns) if (letters[0].left > digits[digits.length - 1].right) add(digits, letters);
  // Digits and letters of one height and close together are one run: it is divided where the space is widest.
  for (const run of longRunsOf(shapes, 1.9)) {
    const gaps = run.slice(1).map((shape, at) => shape.left - run[at].right);
    for (let from = 0; from < run.length; from += 1) for (let digits = 1; digits <= PLATE_DIGITS; digits += 1) for (let letters = 1; letters <= PLATE_LETTERS_MAX; letters += 1) {
      const [between, to] = [from + digits, from + digits + letters];
      if (to > run.length) break;
      const others = gaps.slice(from, to - 1).filter((_, at) => at !== digits - 1);
      if (gaps[between - 1] > Math.max(0, ...others) * 1.15 || digits + letters === PLATE_DIGITS + PLATE_LETTERS_MAX) add(run.slice(from, between), run.slice(between, to));
    }
  }
  // Whole plates first, then the larger.
  const worth = (row: Row) => (row.digits.length + row.letters.length) * 10 + (row.allDigits ? 15 : 0) + (row.allLetters ? 5 : 0);
  return [...found.values()].sort((a, b) => worth(b) - worth(a) || tallOf(b.digits) - tallOf(a.digits));
}

type Box = Readonly<{ left: number; top: number; right: number; bottom: number; x: number; y: number }>;

/** One shape by itself, upright: as tall as the glyph, in the middle of it. */
export function glyphOf(box: Box, isInk: (at: number) => boolean, width: number, slope: number, lean: number): Glyph {
  const [cos, sin] = [1 / Math.hypot(1, slope), slope / Math.hypot(1, slope)];
  // Where the shape begins and ends once it is upright.
  let [left, right, top, bottom] = [Infinity, -Infinity, Infinity, -Infinity];
  for (let y = box.top; y <= box.bottom; y += 1) for (let x = box.left; x <= box.right; x += 1) {
    if (!isInk(y * width + x)) continue;
    const across = (x - box.x - lean * (y - box.y)) / (cos - lean * sin);
    const down = y - box.y - across * sin;
    left = Math.min(left, across); right = Math.max(right, across); top = Math.min(top, down); bottom = Math.max(bottom, down);
  }
  const scaleY = (bottom - top + 1) / GLYPH.height;
  const scaleX = Math.max(scaleY, (right - left + 1) / GLYPH.width);
  const [middleX, middleY] = [(left + right) / 2, (top + bottom) / 2];
  const glyph = new Float32Array(GLYPH.width * GLYPH.height);
  // Each part is an average of sixteen points.
  const points = [-0.375, -0.125, 0.125, 0.375];
  for (let y = 0; y < GLYPH.height; y += 1) for (let x = 0; x < GLYPH.width; x += 1) {
    let ink = 0;
    for (const sy of points) for (const sx of points) {
      const across = middleX + (x + 0.5 + sx - GLYPH.width / 2) * scaleX;
      const down = middleY + (y + 0.5 + sy - GLYPH.height / 2) * scaleY;
      const [px, py] = [Math.round(box.x + across * cos + lean * down), Math.round(box.y + across * sin + down)];
      if (px >= box.left && px <= box.right && py >= box.top && py <= box.bottom && isInk(py * width + px)) ink += 1;
    }
    glyph[y * GLYPH.width + x] = ink / 16;
  }
  return glyph;
}

/** Where a plate may be: the middle of some characters side by side, and how tall they are. */
export type Place = Readonly<{ x: number; y: number; tall: number }>;
type Found = Readonly<{ rows: PlateRow[]; places: Place[] }>;

/**
 * What may be the Latin row of a plate, the likeliest first, at most `most`; and the places where characters stand side by side, for a
 * closer look. `known`: how much a shape looks like a character (0–1).
 */
export function lookForPlate(photo: GrayImage, look: Look, most: number, known: (glyph: Glyph) => number): Found {
  const dark = darkPixels(photo, look);
  const { labels, shapes } = shapesOf(dark, photo.width, photo.height);
  const glyph = (shape: Shape, slope: number, lean: number) => glyphOf(shape, (at) => labels[at] === shape.label, photo.width, slope, lean);
  const rows = rowsOf(shapes, { dark, labels, width: photo.width, height: photo.height }).slice(0, most).map(({ digits, letters, slope, lean, allDigits, allLetters }) => (
    { digits: digits.map((shape) => glyph(shape, slope, lean)), letters: letters.map((shape) => glyph(shape, slope, lean)), allDigits, allLetters }));
  const worth = new Map<Shape, number>();
  const like = (shape: Shape) => { const value = worth.get(shape) ?? known(glyph(shape, 0, 0)); worth.set(shape, value); return value; };
  const groups = runsOf(shapes, PLATE_DIGITS, 1.35).filter((run) => run.length > 1)
    .map((run) => ({ run, worth: run.reduce((sum, shape) => sum + like(shape), 0) }))
    .filter((group) => group.worth > 1).sort((a, b) => b.worth - a.worth);
  const places: Place[] = [];
  for (const { run } of groups) {
    const place = { x: (run[0].x + run[run.length - 1].x) / 2, y: (run[0].y + run[run.length - 1].y) / 2, tall: tallOf(run) };
    if (!places.some((other) => Math.abs(other.x - place.x) < other.tall * 7 && Math.abs(other.y - place.y) < other.tall * 3 && place.tall < other.tall * 2)) places.push(place);
  }
  return { rows, places };
}
