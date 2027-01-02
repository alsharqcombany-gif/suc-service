import type { GrayImage } from "@/features/id-scan/quality";
import { likeness, readGlyphs } from "./plate-glyphs";
import { PLATE_DIGITS } from "./plate";
import { readingOf, type PlateReading } from "./plate-reading";
import { lookForPlate, type Glyph, type Look, type Place } from "./plate-row";

/** Reads a vehicle's plate from its photo, on this device and without a connection: the photo is not sent anywhere to be read. */

/** Longer than this the person is asked instead: a task must not wait for its start. */
const READ_TIMEOUT_MS = 6_000;
type Try = Look & Readonly<{ width: number }>;
const look = (width: number, around: number, ink: number, soft: number): Try => ({ width, around, ink, soft });
/** How the plate is looked for at first: it fills the frame of the app's camera, and may be anywhere and small on any other photo. */
const FIRST: Readonly<Record<"framed" | "whole", readonly Try[]>> = {
  framed: [look(1000, 14, 0.45, 0), look(1000, 14, 0.3, 3)],
  whole: [look(1000, 14, 0.45, 0), look(2000, 60, 0.45, 0), look(1000, 40, 0.45, 0)],
};
/** How the places that may be a plate are looked at again, one way after the other. */
const CLOSER: readonly Look[] = [{ around: 36, ink: 0.45, soft: 0 }, { around: 20, ink: 0.3, soft: 2 }, { around: 10, ink: 0.45, soft: 0 }, { around: 36, ink: 0.3, soft: 1 }];
/** Places looked at closer each time. */
const PLACES = 4;
/** The part of the photo around a place, in heights of its characters, and how tall they become. */
const CLOSE = { width: 24, height: 8, tall: 44 } as const;
/** Rows read each time. */
const ROWS = 12;

/** The frame drawn over the camera, as a share of the 4:3 preview. */
export const PLATE_FRAME = { width: 0.84, height: 0.5 } as const;
/** A little more than the frame: the plate is rarely held exactly in it. */
const AROUND = 1.12;

type Box = Readonly<{ x: number; y: number; width: number; height: number }>;

/** Where the frame was on a photo taken through it: the preview shows the middle 4:3 of the picture. */
function framedBox(width: number, height: number): Box {
  const seen = width / height > 4 / 3 ? { width: height * 4 / 3, height } : { width, height: width * 3 / 4 };
  const box = { width: Math.min(width, seen.width * PLATE_FRAME.width * AROUND), height: Math.min(height, seen.height * PLATE_FRAME.height * AROUND) };
  return { x: (width - box.width) / 2, y: (height - box.height) / 2, ...box };
}

/** One part of the photo in gray. */
function grayPart(photo: ImageBitmap, box: Box, width: number): GrayImage {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(Math.min(width, box.width * 4));
  canvas.height = Math.max(1, Math.round((box.height * canvas.width) / box.width));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("canvas unavailable");
  context.imageSmoothingQuality = "high";
  context.drawImage(photo, box.x, box.y, box.width, box.height, 0, 0, canvas.width, canvas.height);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  const gray = new Uint8ClampedArray(canvas.width * canvas.height);
  for (let at = 0; at < gray.length; at += 1) gray[at] = data[at * 4] * 0.3 + data[at * 4 + 1] * 0.59 + data[at * 4 + 2] * 0.11;
  return { width: canvas.width, height: canvas.height, data: gray };
}

const isCharacter = (glyph: Glyph) => { const likely = likeness(glyph); return 1 - likely[likely.length - 1]; };

/** The plate in one look at the photo: the one read with the most certainty, or null; and where else it may be. */
function plateIn(gray: GrayImage, how: Look): { reading: PlateReading | null; places: Place[] } {
  const { rows, places } = lookForPlate(gray, how, ROWS, isCharacter);
  let best: Readonly<{ reading: PlateReading; worth: number }> | null = null;
  for (const row of rows) {
    const digits = readGlyphs(row.digits, "digits");
    if (digits.text === "") continue;
    const letters = readGlyphs(row.letters, "letters");
    const reading = readingOf(digits.text, letters.text, row);
    if (!reading) continue;
    const worth = reading.digits.length + reading.letters.length * 1.5 + Math.min(digits.sure, reading.letters ? letters.sure : 1);
    if (!best || worth > best.worth) best = { reading, worth };
  }
  return { reading: best?.reading ?? null, places };
}

/** Nothing more to look for. Fewer digits may be a longer plate whose first one was missed, so it is looked at closer before it counts. */
const isWhole = (reading: PlateReading | null) => reading !== null && reading.letters !== "" && reading.digits.length === PLATE_DIGITS;

/**
 * Every reading of the photo, one after the other, until one is whole. `part` gives a part of the photo in gray at a width, so that the
 * same steps are tested on files (`qa-audit/v14/lab/plate-net`).
 */
export async function* readingsOf(size: Readonly<{ width: number; height: number }>, framed: boolean, part: (box: Box, width: number) => GrayImage | Promise<GrayImage>): AsyncGenerator<PlateReading | null> {
  // Each side by name: a browser's picture gives nothing of itself to `...size`.
  const box = framed ? framedBox(size.width, size.height) : { x: 0, y: 0, width: size.width, height: size.height };
  for (const how of framed ? FIRST.framed : FIRST.whole) {
    const gray = await part(box, how.width);
    const { reading, places } = plateIn(gray, how);
    yield reading;
    if (isWhole(reading)) return;
    let short = Boolean(reading?.letters);
    const scale = box.width / gray.width;
    for (const place of places.slice(0, PLACES)) {
      const tall = place.tall * scale;
      const [x, y] = [Math.max(0, box.x + place.x * scale - (tall * CLOSE.width) / 2), Math.max(0, box.y + place.y * scale - (tall * CLOSE.height) / 2)];
      const near = { x, y, width: Math.min(size.width - x, tall * CLOSE.width), height: Math.min(size.height - y, tall * CLOSE.height) };
      const close = await part(near, Math.round((near.width * CLOSE.tall) / tall));
      for (const closer of CLOSER) {
        const again = plateIn(close, closer).reading;
        yield again;
        if (isWhole(again)) return;
        short ||= Boolean(again?.letters);
      }
    }
    if (short) return;
  }
}

/** `framed`: taken through the frame of the app's camera; otherwise the plate may be anywhere on the photo. Empty when nothing was read. */
export async function readPlate(photo: Blob, framed: boolean): Promise<PlateReading[]> {
  const found: PlateReading[] = [];
  const until = performance.now() + READ_TIMEOUT_MS;
  let bitmap: ImageBitmap | null = null;
  try {
    const opened = await createImageBitmap(photo, { imageOrientation: "from-image" });
    bitmap = opened;
    for await (const reading of readingsOf(opened, framed, (box, width) => grayPart(opened, box, width))) {
      if (reading) found.push(reading);
      if (performance.now() > until) break;
      // The screen is drawn between two looks.
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  } catch {
    // Not a photo this device can open: the person is asked.
  } finally {
    bitmap?.close();
  }
  return found;
}
