import { STORED_IMAGE_MAX_EDGE, STORED_IMAGE_QUALITY } from "@/features/photos/model";

/**
 * The one image compressor of the app (global rule, user decision 2026-12-19):
 * every image is passed through here on the device before upload. It scales the
 * longest side down to STORED_IMAGE_MAX_EDGE and re-encodes as JPEG, which also
 * drops metadata such as GPS. Transparent areas become white. The server stores
 * only images that meet the same rule (`detectStoredImage`).
 */

/** Draws a source (decoded image, video frame) and encodes it as a compressed JPEG. `maxEdge`: smaller for icons. Throws when the browser cannot. */
export async function encodeCompressedJpeg(source: CanvasImageSource, width: number, height: number, maxEdge: number = STORED_IMAGE_MAX_EDGE): Promise<Blob> {
  const scale = Math.min(1, Math.min(maxEdge, STORED_IMAGE_MAX_EDGE) / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("canvas unavailable");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", STORED_IMAGE_QUALITY));
  if (!blob || blob.type !== "image/jpeg") throw new Error("encoding failed");
  return blob;
}

/** Compresses an image file (JPEG, PNG, WebP) to a JPEG file ready to upload. Throws when it cannot be decoded. */
export async function compressImage(file: Blob, maxEdge?: number): Promise<File> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    const blob = await encodeCompressedJpeg(bitmap, bitmap.width, bitmap.height, maxEdge);
    const base = file instanceof File && file.name ? file.name.replace(/\.[^.]*$/, "") : "image";
    return new File([blob], `${base || "image"}.jpg`, { type: "image/jpeg" });
  } finally {
    bitmap.close();
  }
}
