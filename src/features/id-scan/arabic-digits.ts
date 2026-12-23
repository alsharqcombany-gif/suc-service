import { ARABIC_DIGIT_TEMPLATES } from "./arabic-digit-templates";
import type { GrayImage } from "./quality";

/**
 * Reads a 10-digit number printed in Arabic digits (٠-٩), which the text recognition library cannot
 * do. Separate printed shapes are compared with stored samples of each digit; anything unsure is
 * refused, and the caller also requires a valid check digit.
 */

export const SHAPE_COLUMNS = 10;
export const SHAPE_ROWS = 14;
/** Shape samples plus how wide and how tall it is compared with the other digits of the number. */
export const SHAPE_SIZE = SHAPE_COLUMNS * SHAPE_ROWS + 2;

type Mark = Readonly<{ left: number; top: number; right: number; bottom: number; pixels: readonly number[] }>;

/** Dark marks on a lighter background, compared with the brightness around each pixel. */
export function findMarks(image: GrayImage): readonly Mark[] {
  const { data, width, height } = image;
  const total = new Float64Array((width + 1) * (height + 1));
  for (let y = 0; y < height; y += 1) {
    let row = 0;
    for (let x = 0; x < width; x += 1) {
      row += data[y * width + x];
      total[(y + 1) * (width + 1) + x + 1] = total[y * (width + 1) + x + 1] + row;
    }
  }
  const reach = Math.max(12, Math.round(width / 40));
  const ink = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const left = Math.max(0, x - reach), right = Math.min(width, x + reach + 1), top = Math.max(0, y - reach), bottom = Math.min(height, y + reach + 1);
    const mean = (total[bottom * (width + 1) + right] - total[top * (width + 1) + right] - total[bottom * (width + 1) + left] + total[top * (width + 1) + left]) / ((right - left) * (bottom - top));
    if (data[y * width + x] < mean * 0.82 - 4) ink[y * width + x] = 1;
  }
  const marks: Mark[] = [];
  const stack: number[] = [];
  for (let start = 0; start < ink.length; start += 1) {
    if (ink[start] !== 1) continue;
    ink[start] = 2;
    stack.push(start);
    const pixels: number[] = [];
    let left = width, right = 0, top = height, bottom = 0;
    while (stack.length) {
      const index = stack.pop()!;
      pixels.push(index);
      const x = index % width, y = (index - x) / width;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
      for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const next = ny * width + nx;
        if (ink[next] === 1) { ink[next] = 2; stack.push(next); }
      }
    }
    if (pixels.length >= 12 && bottom - top < height * 0.2 && right - left < width * 0.1) marks.push({ left, top, right: right + 1, bottom: bottom + 1, pixels });
  }
  return marks;
}

/** A mark as comparable numbers (0-1), independent of its size. `tallest`: the tallest digit beside it. */
export function describeMark(mark: Mark, imageWidth: number, tallest: number): Float32Array {
  const shape = new Float32Array(SHAPE_SIZE);
  const width = mark.right - mark.left, height = mark.bottom - mark.top;
  // Same scale both ways, centred: a stroke (١) must not be stretched into a block (٠).
  const size = Math.max(width / SHAPE_COLUMNS, height / SHAPE_ROWS);
  const offsetX = (SHAPE_COLUMNS - width / size) / 2, offsetY = (SHAPE_ROWS - height / size) / 2;
  for (const index of mark.pixels) {
    const px = index % imageWidth, py = (index - px) / imageWidth;
    const x = (px + 0.5 - mark.left) / size + offsetX - 0.5, y = (py + 0.5 - mark.top) / size + offsetY - 0.5;
    const column = Math.floor(x), row = Math.floor(y);
    for (let dy = 0; dy <= 1; dy += 1) for (let dx = 0; dx <= 1; dx += 1) {
      const c = column + dx, r = row + dy;
      if (c < 0 || r < 0 || c >= SHAPE_COLUMNS || r >= SHAPE_ROWS) continue;
      shape[r * SHAPE_COLUMNS + c] += (1 - Math.abs(x - c)) * (1 - Math.abs(y - r)) / (size * size);
    }
  }
  for (let index = 0; index < SHAPE_COLUMNS * SHAPE_ROWS; index += 1) shape[index] = Math.min(1, shape[index]);
  shape[SHAPE_SIZE - 2] = Math.min(1, width / tallest) * 3;
  shape[SHAPE_SIZE - 1] = (height / tallest) * 3;
  return shape;
}

/** Groups marks standing on one line, close together, left to right. */
export function findRuns(marks: readonly Mark[]): readonly (readonly Mark[])[] {
  const runs: Mark[][] = [];
  const used = new Set<Mark>();
  for (const anchor of [...marks].sort((a, b) => (b.bottom - b.top) - (a.bottom - a.top))) {
    const tall = anchor.bottom - anchor.top;
    if (used.has(anchor) || tall < 10) continue;
    const middle = (anchor.top + anchor.bottom) / 2;
    const line = marks.filter((mark) => !used.has(mark) && Math.abs((mark.top + mark.bottom) / 2 - middle) < tall * 0.45 && mark.right - mark.left < tall * 1.5 && mark.bottom - mark.top > tall * 0.1)
      .sort((a, b) => a.left - b.left);
    let run: Mark[] = [];
    const parts: Mark[][] = [];
    for (const mark of line) {
      const before = run[run.length - 1];
      if (before && mark.left - before.right > tall * 0.95) { parts.push(run); run = []; }
      run.push(mark);
    }
    parts.push(run);
    for (const part of parts) if (part.includes(anchor)) { part.forEach((mark) => used.add(mark)); runs.push(part); }
  }
  return runs;
}

export type DigitTemplate = Readonly<{ label: string; shape: Float32Array }>;

let decoded: readonly DigitTemplate[] | null = null;
function templates(): readonly DigitTemplate[] {
  return decoded ??= ARABIC_DIGIT_TEMPLATES.map(([label, text]) => {
    const bytes = atob(text);
    return { label, shape: Float32Array.from({ length: SHAPE_SIZE }, (_, index) => (bytes.charCodeAt(index) / 255) * (index < SHAPE_SIZE - 2 ? 1 : 3)) };
  });
}

/** The digit (or "/") a shape resembles; "?" when nothing is close or two are about equally close. */
export function classifyShape(shape: Float32Array, samples: readonly DigitTemplate[]): string {
  const nearest = new Map<string, number>();
  for (const sample of samples) {
    let gap = 0;
    for (let index = 0; index < SHAPE_SIZE; index += 1) gap += (shape[index] - sample.shape[index]) ** 2;
    if (gap < (nearest.get(sample.label) ?? Infinity)) nearest.set(sample.label, gap);
  }
  const [first, second] = [...nearest].sort((a, b) => a[1] - b[1]);
  if (!first || first[1] > 24 || (second && second[1] < first[1] * 1.1)) return "?";
  return first[0];
}

/** Every line of exactly 10 surely read Arabic digits, as Western digits, one per text line. */
export function readArabicDigitLines(image: GrayImage, samples: readonly DigitTemplate[] = templates()): string {
  const lines: string[] = [];
  for (const run of findRuns(findMarks(image))) {
    if (run.length !== 10) continue;
    const tallest = Math.max(...run.map((mark) => mark.bottom - mark.top));
    const text = run.map((mark) => classifyShape(describeMark(mark, image.width, tallest), samples)).join("");
    if (/^[0-9]{10}$/.test(text)) lines.push(text);
  }
  return lines.join("\n");
}
