import { GLYPH, type Glyph } from "./plate-row";
import { WEIGHTS } from "./plate-weights";

/**
 * Reads one digit or one letter of a Saudi plate (2027-01-02). A general text reader took the narrow 9 of a plate for a 3 and its 6 for a
 * 5, and was sure of it; these small networks know only the characters a plate can have, and "none of them". They were trained on drawn
 * characters and a few real ones (`qa-audit/v14/lab/plate-net`), are part of the app, and so work without a connection.
 */
const CHARACTERS = "0123456789ABDEGHJKLNRSTUVXZ";
const DIGITS = 10;
const NONE = CHARACTERS.length;
/** Below this it is not read (0–1). */
const SURE = 0.6;

const [W, H] = [GLYPH.width, GLYPH.height];
/** Shapes looked for in the first layer and in the second, and the size between the last two. */
const [FIRST, SECOND, INNER] = [8, 16, 48];

type Layer = Readonly<{ weights: Float32Array; add: Float32Array }>;
type Network = Readonly<Record<"first" | "second" | "inner" | "last", Layer>>;
let networks: readonly Network[] | null = null;

/** Each list of weights: one number for its scale, and one byte for each weight. */
function load(): readonly Network[] {
  const part = ([scale, bytes]: readonly [number, string]) => Float32Array.from(atob(bytes), (char) => (((char.charCodeAt(0) + 128) % 256) - 128) * scale);
  const layer = ([weights, add]: readonly (readonly [number, string])[]) => ({ weights: part(weights), add: part(add) });
  return WEIGHTS.map((one) => ({ first: layer(one.first), second: layer(one.second), inner: layer(one.inner), last: layer(one.last) }));
}

/** Looks for `to` shapes of 3 × 3 in `from` pictures, and keeps the strongest of each 2 × 2. */
function look(input: Float32Array, width: number, height: number, from: number, to: number, { weights, add }: Layer): Float32Array {
  const [w, h] = [width >> 1, height >> 1];
  const output = new Float32Array(to * w * h);
  for (let shape = 0; shape < to; shape += 1) for (let y = 0; y < h * 2; y += 1) for (let x = 0; x < w * 2; x += 1) {
    let sum = add[shape];
    for (let picture = 0; picture < from; picture += 1) for (let dy = -1; dy <= 1; dy += 1) {
      const line = y + dy;
      if (line < 0 || line >= height) continue;
      for (let dx = -1; dx <= 1; dx += 1) {
        const at = x + dx;
        if (at >= 0 && at < width) sum += input[(picture * height + line) * width + at] * weights[(shape * from + picture) * 9 + (dy + 1) * 3 + dx + 1];
      }
    }
    const place = (shape * h + (y >> 1)) * w + (x >> 1);
    if (sum > output[place]) output[place] = sum;
  }
  return output;
}

function dense(input: Float32Array, size: number, { weights, add }: Layer): Float32Array {
  return Float32Array.from({ length: size }, (_, out) => {
    let sum = add[out];
    for (let at = 0; at < input.length; at += 1) sum += input[at] * weights[out * input.length + at];
    return sum;
  });
}

function sharesBy(layers: Network, glyph: Glyph): Float32Array {
  const first = look(glyph, W, H, 1, FIRST, layers.first);
  const second = look(first, W >> 1, H >> 1, FIRST, SECOND, layers.second);
  const scores = dense(dense(second, INNER, layers.inner).map((value) => Math.max(0, value)), NONE + 1, layers.last);
  const top = Math.max(...scores);
  const shares = scores.map((score) => Math.exp(score - top));
  const all = shares.reduce((sum, share) => sum + share, 0);
  return shares.map((share) => share / all);
}

/**
 * How likely the shape is each character, and, last, none of them (0–1). Three networks that learned apart are asked, because
 * they rarely make the same mistake: one that is sure alone does not decide.
 */
export function likeness(glyph: Glyph): Float32Array {
  networks ??= load();
  const all = networks.map((layers) => sharesBy(layers, glyph));
  return all[0].map((_, at) => all.reduce((sum, shares) => sum + shares[at], 0) / all.length);
}

/** What the shapes say, each being a digit, or each a letter; `sure`: of the least certain one. "" when one of them cannot be read. */
export function readGlyphs(glyphs: readonly Glyph[], among: "digits" | "letters"): Readonly<{ text: string; sure: number }> {
  const [from, to] = among === "digits" ? [0, DIGITS] : [DIGITS, NONE];
  let text = "";
  let sure = 1;
  for (const glyph of glyphs) {
    const likely = likeness(glyph);
    // A "5" where a letter stands is the "S": only the kind that belongs there, and "none", are compared.
    let [best, all] = [from, likely[NONE]];
    for (let at = from; at < to; at += 1) { all += likely[at]; if (likely[at] > likely[best]) best = at; }
    const share = all > 0 ? likely[best] / all : 0;
    if (share < SURE) return { text: "", sure: 0 };
    text += CHARACTERS[best];
    sure = Math.min(sure, share);
  }
  return { text, sure };
}
