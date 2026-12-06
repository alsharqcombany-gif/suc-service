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

export type PhotoError = "invalidCard" | "invalidFile" | "tooLarge" | "forbidden" | "failed";

export type PhotoCard = Readonly<{ id: string; title: string; plate: string | null; branch: string | null }>;

export type UploadedPhoto = Readonly<{ id: string; createdAt: string; url: string | null }>;
