/** A value made of parts that are read separately (counts per source), with the time each part was read. */
export type PartsRecord<V> = Readonly<{ userId: string; value: V; at: Readonly<Record<string, number>> }>;

/** The parts that must be read again: missing, or read before `since`. */
export function staleParts(record: PartsRecord<unknown> | null, parts: readonly string[], since: number): string[] {
  return parts.filter((part) => (record?.at[part] ?? Number.NEGATIVE_INFINITY) < since);
}

/** The record after `parts` were read (starting at `startedAt`). */
export function withParts<V>(record: PartsRecord<V> | null, userId: string, value: V, parts: readonly string[], startedAt: number): PartsRecord<V> {
  return { userId, value, at: { ...record?.at, ...Object.fromEntries(parts.map((part) => [part, startedAt])) } };
}
