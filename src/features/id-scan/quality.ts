/**
 * Photo quality of an ID card, judged from its pixels only. It never looks at whether the number
 * could be read: a clear photo passes even when text recognition fails (user decision 2026-12-23).
 */

/** Grey levels 0-255, row by row. */
export type GrayImage = Readonly<{ data: Uint8Array | Uint8ClampedArray; width: number; height: number }>;

/** What to fix, in the order it is told to the person. */
export type PhotoProblem = "dark" | "overexposed" | "edges" | "tooFar" | "tooClose" | "tilted" | "glare" | "unreadable" | "blurry";

export type CardCorners = Readonly<{ topLeft: Point; topRight: Point; bottomLeft: Point; bottomRight: Point }>;
type Point = Readonly<{ x: number; y: number }>;

export type PhotoCheck = Readonly<{ problems: readonly PhotoProblem[]; card: CardCorners | null }>;

/** Width to height of an ID-1 card (85.60 x 53.98 mm). */
export const CARD_RATIO = 85.6 / 53.98;
/** The checked area is this much wider and taller than the on-screen card frame. */
export const FRAME_MARGIN = 1.18;
/** Width at which photos are checked; larger photos are reduced to it first. */
export const CHECK_WIDTH = 900;

const EDGE_WIDTH = 360;
const SEGMENTS = 12;
const LIMITS = {
  darkMean: 70, brightShare: 0.3, brightMean: 238, glareCells: 2, contrast: 45, sharpness: 0.27,
  minFill: 0.7, maxFill: 0.97, maxTilt: 6, ratioTolerance: 0.13, minDetail: 0.004, edgeStep: 7,
};

export function toGray(rgba: Uint8ClampedArray, width: number, height: number): GrayImage {
  const data = new Uint8Array(width * height);
  for (let index = 0, at = 0; index < data.length; index += 1, at += 4) data[index] = (rgba[at] * 77 + rgba[at + 1] * 150 + rgba[at + 2] * 29) >> 8;
  return { data, width, height };
}

/** Reduces to `width` by averaging, so noise and fine texture do not count as edges. */
function reduce(image: GrayImage, width: number): GrayImage {
  if (image.width <= width) return image;
  const scale = image.width / width;
  const height = Math.max(1, Math.floor(image.height / scale));
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    const top = Math.floor(y * scale), bottom = Math.min(image.height, Math.max(top + 1, Math.floor((y + 1) * scale)));
    for (let x = 0; x < width; x += 1) {
      const left = Math.floor(x * scale), right = Math.min(image.width, Math.max(left + 1, Math.floor((x + 1) * scale)));
      let sum = 0;
      for (let row = top; row < bottom; row += 1) for (let column = left; column < right; column += 1) sum += image.data[row * image.width + column];
      data[y * width + x] = sum / ((bottom - top) * (right - left));
    }
  }
  return { data, width, height };
}

/** position = offset + slope * along */
type Line = Readonly<{ offset: number; slope: number; support: number }>;

/** Straight edges that run along one side of the card, found in the outer 45% of the area on that side. */
function sideLines(image: GrayImage, vertical: boolean, fromEnd: boolean): readonly Line[] {
  const across = vertical ? image.width : image.height;
  const along = vertical ? image.height : image.width;
  const at = (position: number, step: number) => (vertical ? image.data[step * image.width + position] : image.data[position * image.width + step]);
  const start = Math.floor(along * 0.2), length = Math.floor((along * 0.6) / SEGMENTS);
  const low = fromEnd ? Math.floor(across * 0.55) : 2, high = fromEnd ? across - 2 : Math.floor(across * 0.45);
  const peaks: { along: number; position: number }[][] = [];
  for (let segment = 0; segment < SEGMENTS; segment += 1) {
    const from = start + segment * length;
    const profile = new Float32Array(across);
    for (let position = low; position < high; position += 1) {
      let sum = 0;
      for (let step = from; step < from + length; step += 1) sum += at(position + 1, step) - at(position - 1, step);
      profile[position] = Math.abs(sum / length);
    }
    const found: { along: number; position: number }[] = [];
    for (let position = low + 1; position < high - 1; position += 1) {
      if (profile[position] >= 7 && profile[position] >= profile[position - 1] && profile[position] > profile[position + 1]) found.push({ along: from + length / 2, position });
    }
    peaks.push(found);
  }
  const lines: Line[] = [];
  for (let a = 0; a < 4; a += 1) for (let b = SEGMENTS - 4; b < SEGMENTS; b += 1) for (const p of peaks[a]) for (const q of peaks[b]) {
    const slope = (q.position - p.position) / (q.along - p.along);
    if (Math.abs(slope) > 0.25) continue;
    const offset = p.position - slope * p.along;
    const support = peaks.filter((list) => list.some((peak) => Math.abs(offset + slope * peak.along - peak.position) <= 1.6)).length;
    if (support < SEGMENTS - 3) continue;
    const middle = offset + slope * (along / 2);
    const same = lines.findIndex((line) => Math.abs(line.offset + line.slope * (along / 2) - middle) < 4);
    if (same < 0) lines.push({ offset, slope, support });
    else if (lines[same].support < support) lines[same] = { offset, slope, support };
  }
  // A row of print is not the card's edge: the card and what it lies on must differ on the two sides.
  const besideLevel = (line: Line, side: number) => {
    const levels: number[] = [];
    for (let step = start; step < along - start; step += 2) for (let gap = 3; gap <= 5; gap += 1) {
      const position = Math.round(line.offset + line.slope * step + side * gap);
      if (position >= 0 && position < across) levels.push(at(position, step));
    }
    return levels.sort((a, b) => a - b)[levels.length >> 1] ?? 0;
  };
  const outward = (line: Line) => (line.offset + line.slope * (along / 2)) * (fromEnd ? -1 : 1);
  return lines.filter((line) => Math.abs(besideLevel(line, 1) - besideLevel(line, -1)) >= LIMITS.edgeStep).sort((left, right) => outward(left) - outward(right)).slice(0, 8);
}

function cross(vertical: Line, horizontal: Line): Point {
  const y = (horizontal.offset + horizontal.slope * vertical.offset) / (1 - horizontal.slope * vertical.slope);
  return { x: vertical.offset + vertical.slope * y, y };
}

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

type FoundCard = Readonly<{ corners: CardCorners; width: number; tilt: number }>;

/** The largest four-sided shape with the proportions of an ID card whose four edges are all visible. */
function findCard(image: GrayImage): FoundCard | null {
  const [lefts, rights, tops, bottoms] = [sideLines(image, true, false), sideLines(image, true, true), sideLines(image, false, false), sideLines(image, false, true)];
  let best: FoundCard | null = null, bestScore = 0;
  for (const left of lefts) for (const right of rights) for (const top of tops) for (const bottom of bottoms) {
    const corners = { topLeft: cross(left, top), topRight: cross(right, top), bottomLeft: cross(left, bottom), bottomRight: cross(right, bottom) };
    if (Object.values(corners).some((point) => point.x < 0 || point.y < 0 || point.x > image.width || point.y > image.height)) continue;
    const upper = distance(corners.topLeft, corners.topRight), lower = distance(corners.bottomLeft, corners.bottomRight);
    const near = distance(corners.topLeft, corners.bottomLeft), far = distance(corners.topRight, corners.bottomRight);
    if (Math.min(upper, lower) / Math.max(upper, lower) < 0.88 || Math.min(near, far) / Math.max(near, far) < 0.88) continue;
    const width = (upper + lower) / 2, offRatio = Math.abs(width / ((near + far) / 2) / CARD_RATIO - 1);
    if (offRatio > LIMITS.ratioTolerance) continue;
    const score = width * (1 - offRatio) * (left.support + right.support + top.support + bottom.support);
    if (score > bestScore) {
      bestScore = score;
      best = { corners, width, tilt: Math.abs(Math.atan((top.slope + bottom.slope) / 2)) * (180 / Math.PI) };
    }
  }
  return best;
}

/**
 * How abrupt the strongest edges are, 0-1: the steepest step between neighbouring pixels as a share
 * of the whole change across the edge. Unlike a plain Laplacian it does not depend on the lighting.
 */
function sharpnessAlong(image: GrayImage, box: Box, contrast: number, vertical: boolean): { sharpness: number; share: number } {
  const step = vertical ? image.width : 1;
  const values: number[] = [];
  let checked = 0;
  for (let y = box.top + 6; y < box.bottom - 6; y += vertical ? 1 : 2) for (let x = box.left + 6; x < box.right - 6; x += vertical ? 2 : 1) {
    checked += 1;
    const index = y * image.width + x;
    const slope = Math.abs(image.data[index + step] - image.data[index]);
    if (slope < contrast * 0.06) continue;
    if (slope < Math.abs(image.data[index] - image.data[index - step]) || slope <= Math.abs(image.data[index + 2 * step] - image.data[index + step])) continue;
    let low = 255, high = 0;
    for (let offset = -4; offset <= 5; offset += 1) {
      const value = image.data[index + offset * step];
      if (value < low) low = value;
      if (value > high) high = value;
    }
    if (high - low >= contrast * 0.5) values.push(slope / (high - low));
  }
  values.sort((a, b) => a - b);
  return { sharpness: values.length ? values[Math.floor(values.length * 0.6)] : 0, share: values.length / Math.max(1, checked) };
}

type Box = Readonly<{ left: number; top: number; right: number; bottom: number }>;

/** Checks the area around the card frame (`FRAME_MARGIN`), or a chosen photo cut to that shape. */
export function checkCardPhoto(input: GrayImage): PhotoCheck {
  const image = reduce(input, CHECK_WIDTH);
  const small = reduce(image, EDGE_WIDTH);
  const found = findCard(small);
  const scale = image.width / small.width;
  // Without a card, light is still judged on the middle so the advice stays useful.
  const box: Box = found ? {
    left: Math.max(0, Math.round(Math.max(found.corners.topLeft.x, found.corners.bottomLeft.x) * scale) + 6),
    top: Math.max(0, Math.round(Math.max(found.corners.topLeft.y, found.corners.topRight.y) * scale) + 6),
    right: Math.min(image.width, Math.round(Math.min(found.corners.topRight.x, found.corners.bottomRight.x) * scale) - 6),
    bottom: Math.min(image.height, Math.round(Math.min(found.corners.bottomLeft.y, found.corners.bottomRight.y) * scale) - 6),
  } : { left: Math.round(image.width * 0.15), top: Math.round(image.height * 0.15), right: Math.round(image.width * 0.85), bottom: Math.round(image.height * 0.85) };

  const histogram = new Uint32Array(256);
  const columns = 12, rows = 8;
  const burnt = new Uint32Array(columns * rows), cellSize = new Uint32Array(columns * rows);
  let sum = 0, count = 0;
  for (let y = box.top; y < box.bottom; y += 1) for (let x = box.left; x < box.right; x += 1) {
    const value = image.data[y * image.width + x];
    const cell = Math.floor(((y - box.top) * rows) / (box.bottom - box.top)) * columns + Math.floor(((x - box.left) * columns) / (box.right - box.left));
    histogram[value] += 1; sum += value; count += 1; cellSize[cell] += 1;
    if (value >= 250) burnt[cell] += 1;
  }
  const level = (share: number) => { let seen = 0; for (let value = 0; value < 256; value += 1) { seen += histogram[value]; if (seen >= count * share) return value; } return 255; };
  const mean = sum / Math.max(1, count), contrast = level(0.98) - level(0.02);
  const brightShare = histogram.slice(250).reduce((total, value) => total + value, 0) / Math.max(1, count);
  const burntCells = burnt.reduce((total, value, cell) => total + (value > cellSize[cell] * 0.85 ? 1 : 0), 0);

  const problems: PhotoProblem[] = [];
  if (mean < LIMITS.darkMean) problems.push("dark");
  else if (brightShare > LIMITS.brightShare || mean > LIMITS.brightMean) problems.push("overexposed");
  if (!found) problems.push("edges");
  else {
    if (found.width < small.width * LIMITS.minFill) problems.push("tooFar");
    else if (found.width > small.width * LIMITS.maxFill) problems.push("tooClose");
    if (found.tilt > LIMITS.maxTilt) problems.push("tilted");
  }
  if (!problems.includes("overexposed") && burntCells >= LIMITS.glareCells) problems.push("glare");
  if (contrast < LIMITS.contrast) problems.push("unreadable");
  else {
    const across = sharpnessAlong(image, box, contrast, false), down = sharpnessAlong(image, box, contrast, true);
    if (Math.min(across.sharpness, down.sharpness) < LIMITS.sharpness) problems.push("blurry");
    else if (Math.min(across.share, down.share) < LIMITS.minDetail) problems.push("unreadable");
  }

  const ratio = input.width / small.width;
  const enlarge = (point: Point) => ({ x: point.x * ratio, y: point.y * ratio });
  return { problems, card: found && {
    topLeft: enlarge(found.corners.topLeft), topRight: enlarge(found.corners.topRight),
    bottomLeft: enlarge(found.corners.bottomLeft), bottomRight: enlarge(found.corners.bottomRight),
  } };
}
