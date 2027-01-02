/**
 * How many quarter turns to the left each photo was given in the viewer: a photo taken with the phone on its side is
 * upright after one. Kept while the app is open, so it is still upright when opened again; the stored file is never changed.
 */
const turnsByPhoto = new Map<string, number>();
const listeners = new Set<() => void>();

/** A stored photo gets a new signed address on every read of the page; what stays is the part before its token. */
export function photoKey(src: string): string {
  return src.includes("/storage/v1/object/sign/") ? src.split("?", 1)[0]! : src;
}

export function photoTurns(src: string): number {
  return turnsByPhoto.get(photoKey(src)) ?? 0;
}

export function turnPhoto(src: string): void {
  turnsByPhoto.set(photoKey(src), photoTurns(src) + 1);
  for (const listener of listeners) listener();
}

export function subscribeToTurns(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
