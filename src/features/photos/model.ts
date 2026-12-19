/**
 * Maintenance photo validation. The file type is decided from the file's own
 * bytes (magic numbers), never from its name or the browser's MIME claim.
 */

export const PHOTO_MAX_BYTES = 5 * 1024 * 1024;

export type PhotoType = Readonly<{ contentType: "image/jpeg" | "image/png" | "image/webp"; extension: "jpg" | "png" | "webp" }>;

export function detectPhotoType(bytes: Uint8Array): PhotoType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { contentType: "image/jpeg", extension: "jpg" };
  if (bytes.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((byte, index) => bytes[index] === byte)) {
    return { contentType: "image/png", extension: "png" };
  }
  if (bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP") {
    return { contentType: "image/webp", extension: "webp" };
  }
  return null;
}

/**
 * Global image rule (user decision 2026-12-19): every image is compressed on the
 * device before it is stored, by `compressImage` (src/components/media/compress-image.ts):
 * re-encoded as JPEG (metadata such as GPS dropped) with its longest side at most
 * this many pixels. Every upload route stores only images that pass `detectStoredImage`.
 */
export const STORED_IMAGE_MAX_EDGE = 1600;
/** JPEG quality used by the device compression. */
export const STORED_IMAGE_QUALITY = 0.82;

/** Pixel size from a JPEG's frame header (SOFn), or null when the bytes are not a readable JPEG. */
export function jpegDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 3 < bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    const marker = bytes[offset + 1];
    if (marker === 0xff) { offset += 1; continue; } // fill byte
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; } // no length
    if (marker === 0xd9 || marker === 0xda) return null; // end of image / scan data before any frame header
    const length = (bytes[offset + 2] << 8) | bytes[offset + 3];
    if (length < 2) return null;
    const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrame) {
      if (offset + 8 >= bytes.length) return null;
      const height = (bytes[offset + 5] << 8) | bytes[offset + 6];
      const width = (bytes[offset + 7] << 8) | bytes[offset + 8];
      return width > 0 && height > 0 ? { width, height } : null;
    }
    offset += 2 + length;
  }
  return null;
}

/**
 * The type of an image that may be stored under the global compression rule: a
 * JPEG whose longest side is at most STORED_IMAGE_MAX_EDGE. Anything else (an
 * original PNG/WebP, a full-size camera file) is refused.
 */
export function detectStoredImage(bytes: Uint8Array): PhotoType | null {
  const type = detectPhotoType(bytes);
  if (type?.contentType !== "image/jpeg") return null;
  const size = jpegDimensions(bytes);
  if (!size || Math.max(size.width, size.height) > STORED_IMAGE_MAX_EDGE) return null;
  return type;
}

export type PhotoError = "invalidCard" | "invalidFile" | "tooLarge" | "forbidden" | "failed";

export type PhotoCard = Readonly<{ id: string; title: string; plate: string | null; branch: string | null }>;

export type UploadedPhoto = Readonly<{ id: string; createdAt: string; url: string | null }>;
