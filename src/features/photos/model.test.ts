import { test } from "node:test";
import assert from "node:assert/strict";
import { detectStoredImage, jpegDimensions, STORED_IMAGE_MAX_EDGE } from "./model";

/** A minimal JPEG prefix: SOI, an APP0 segment, then a baseline frame header (SOF0) of the given size. */
function jpeg(width: number, height: number, frameMarker = 0xc0): Uint8Array {
  return new Uint8Array([
    0xff, 0xd8,
    0xff, 0xe0, 0x00, 0x06, 0x4a, 0x46, 0x49, 0x46, // APP0, length 6
    0xff, frameMarker, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x03,
    0xff, 0xd9,
  ]);
}

test("reads JPEG dimensions from the frame header", () => {
  assert.deepEqual(jpegDimensions(jpeg(1600, 1200)), { width: 1600, height: 1200 });
  assert.deepEqual(jpegDimensions(jpeg(800, 1600, 0xc2)), { width: 800, height: 1600 }); // progressive
});

test("no dimensions for non-JPEG or truncated bytes", () => {
  assert.equal(jpegDimensions(new Uint8Array([0x89, 0x50, 0x4e, 0x47])), null);
  assert.equal(jpegDimensions(jpeg(100, 100).slice(0, 12)), null);
  assert.equal(jpegDimensions(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0x00, 0x02])), null); // scan before frame
});

test("stores only compressed JPEGs (longest side within the limit)", () => {
  assert.equal(detectStoredImage(jpeg(STORED_IMAGE_MAX_EDGE, 900))?.contentType, "image/jpeg");
  assert.equal(detectStoredImage(jpeg(1200, STORED_IMAGE_MAX_EDGE))?.extension, "jpg");
  assert.equal(detectStoredImage(jpeg(STORED_IMAGE_MAX_EDGE + 1, 900)), null);
  assert.equal(detectStoredImage(jpeg(3024, 4032)), null); // full-size phone photo
});

test("refuses PNG and WebP originals", () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const webp = new Uint8Array([...new TextEncoder().encode("RIFF"), 0, 0, 0, 0, ...new TextEncoder().encode("WEBP")]);
  assert.equal(detectStoredImage(png), null);
  assert.equal(detectStoredImage(webp), null);
});
