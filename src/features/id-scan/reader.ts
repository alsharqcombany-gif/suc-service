import type { Worker } from "tesseract.js";
import { readArabicDigitLines } from "./arabic-digits";
import { straightenCard, stretchContrast } from "./card-image";
import { agreedIdNumber } from "./number";
import type { CardCorners, GrayImage } from "./quality";

/**
 * Reads the ID number on this device only: the recognition files are served by this app
 * (`public/ocr`, copied by scripts/copy-ocr-assets.mjs) and the photo is never sent anywhere.
 */

/** A slow device must not keep the person waiting: they can type the number instead. */
const READ_TIMEOUT_MS = 30_000;

let worker: Promise<Worker> | null = null;

/** A recognizer of Latin letters and digits, from this app's own files; also used for vehicle plates (`vehicles/read-plate.ts`). */
export function startRecognizer(): Promise<Worker> {
  const base = `${window.location.origin}/ocr`;
  return import("tesseract.js").then(({ createWorker, OEM }) => createWorker("eng", OEM.LSTM_ONLY, { workerPath: `${base}/worker.min.js`, corePath: base, langPath: base, workerBlobURL: false, errorHandler: () => undefined }));
}

/** Starts loading the recognition files, so they are ready once the photo is taken. */
export function prepareIdReader(): void {
  if (worker) return;
  const starting = startRecognizer();
  worker = starting;
  starting.catch(() => { if (worker === starting) worker = null; });
}

/** Frees the memory used for reading. */
export function releaseIdReader(): void {
  const current = worker;
  worker = null;
  void current?.then((running) => running.terminate()).catch(() => undefined);
}

export function toCanvas(image: GrayImage): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("canvas unavailable");
  const pixels = context.createImageData(image.width, image.height);
  for (let index = 0; index < image.data.length; index += 1) {
    pixels.data.fill(image.data[index], index * 4, index * 4 + 3);
    pixels.data[index * 4 + 3] = 255;
  }
  context.putImageData(pixels, 0, 0);
  return canvas;
}

/**
 * The number on a card whose photo passed the quality check, or null when it is not certain (for
 * example an unusual print of Arabic digits). Null says nothing about the photo.
 */
export async function readIdNumber(photo: GrayImage, corners: CardCorners): Promise<string | null> {
  const card = straightenCard(photo, corners);
  const readings = [readArabicDigitLines(card)];
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    prepareIdReader();
    const recognize = async () => {
      const running = await worker!;
      for (const look of [card, stretchContrast(card)]) readings.push((await running.recognize(toCanvas(look))).data.text);
    };
    await Promise.race([recognize(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("reading timed out")), READ_TIMEOUT_MS); })]);
  } catch {
    // Files not loaded, or too slow: use what was read so far. A stuck reader is not kept.
    releaseIdReader();
  } finally {
    clearTimeout(timer);
  }
  return agreedIdNumber(readings);
}
