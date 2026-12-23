// Copies the on-device text recognition files (ID card scan) from node_modules to public/ocr, so the
// browser loads them from this app and never from a CDN. Runs before `dev` and every build.
import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const target = path.join(root, "public", "ocr");
const files = [
  "tesseract.js/dist/worker.min.js",
  // The browser downloads only the one it supports.
  "tesseract.js-core/tesseract-core-lstm.wasm.js",
  "tesseract.js-core/tesseract-core-simd-lstm.wasm.js",
  "tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm.js",
  "@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz",
];

await mkdir(target, { recursive: true });
await Promise.all(files.map((file) => copyFile(path.join(root, "node_modules", file), path.join(target, path.basename(file)))));
