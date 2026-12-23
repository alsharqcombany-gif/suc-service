import { CARD_RATIO, type CardCorners, type GrayImage } from "./quality";

/** The card alone, straightened, `width` pixels wide. */
export function straightenCard(image: GrayImage, card: CardCorners, width = 1300): GrayImage {
  const height = Math.round(width / CARD_RATIO);
  const data = new Uint8Array(width * height);
  const clamp = (value: number, limit: number) => Math.max(0, Math.min(limit, value));
  for (let y = 0; y < height; y += 1) {
    const down = (y + 0.5) / height;
    const startX = card.topLeft.x + (card.bottomLeft.x - card.topLeft.x) * down, startY = card.topLeft.y + (card.bottomLeft.y - card.topLeft.y) * down;
    const endX = card.topRight.x + (card.bottomRight.x - card.topRight.x) * down, endY = card.topRight.y + (card.bottomRight.y - card.topRight.y) * down;
    for (let x = 0; x < width; x += 1) {
      const across = (x + 0.5) / width;
      const fromX = clamp(startX + (endX - startX) * across - 0.5, image.width - 1.001), fromY = clamp(startY + (endY - startY) * across - 0.5, image.height - 1.001);
      const left = Math.floor(fromX), top = Math.floor(fromY), dx = fromX - left, dy = fromY - top;
      const at = top * image.width + left;
      data[y * width + x] = (image.data[at] * (1 - dx) + image.data[at + 1] * dx) * (1 - dy) + (image.data[at + image.width] * (1 - dx) + image.data[at + image.width + 1] * dx) * dy;
    }
  }
  return { data, width, height };
}

/** Spreads the grey levels so faint print becomes dark: a second, different look at the same card. */
export function stretchContrast(image: GrayImage): GrayImage {
  const histogram = new Uint32Array(256);
  for (const value of image.data) histogram[value] += 1;
  const level = (share: number) => { let seen = 0; for (let value = 0; value < 256; value += 1) { seen += histogram[value]; if (seen >= image.data.length * share) return value; } return 255; };
  const low = level(0.02), range = Math.max(1, level(0.6) - low);
  return { ...image, data: image.data.map((value) => Math.max(0, Math.min(255, ((value - low) / range) * 255))) };
}
