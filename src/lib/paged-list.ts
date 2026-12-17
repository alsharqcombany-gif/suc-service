/**
 * Pure helpers for lists read from the server page by page (`usePagedList`, 2026-12-17).
 *
 * `PageCache` keeps the pages already loaded for a browser tab, so a card that is shown again
 * (back to the dashboard, a filter chosen again) does not ask for them a second time. It is meant
 * for append-only feeds (card events) and is only trusted while the server's current first page
 * is still the start of what was kept: a new or changed record changes the first page, and the
 * list starts again from it. Memory only, a few entries, nothing stored on the device.
 */

export type Identified = { id: string | number };
/**
 * `cursor`: where the next page starts, when the server gives one (a filtered list may have read
 * past its last item); without it the next page starts after the last item.
 */
export type ListState<T> = Readonly<{ items: readonly T[]; hasMore: boolean; cursor?: string | null; version?: string; total?: number | null }>;

/** Appends a page to a list, leaving out items it already shows. */
export function appendPage<T extends Identified>(list: ListState<T>, page: ListState<T>): ListState<T> {
  const seen = new Set(list.items.map((item) => item.id));
  // The total comes with the first page (`total`); later pages keep it.
  return { items: [...list.items, ...page.items.filter((item) => !seen.has(item.id))], hasMore: page.hasMore, cursor: page.cursor, version: list.version, total: page.total ?? list.total };
}

/**
 * A fresh first page followed by the pages already loaded after it, when the first page is still how
 * `loaded` begins and both were read at the same `version` (none of the loaded pages can have
 * changed since); else `first`.
 */
export function withLoadedTail<T extends Identified>(loaded: ListState<T> | undefined, first: ListState<T>): ListState<T> {
  if (!loaded || loaded.version !== first.version || first.items.length === 0 || loaded.items.length <= first.items.length) return first;
  if (!first.items.every((item, index) => loaded.items[index]?.id === item.id)) return first;
  return { items: [...first.items, ...loaded.items.slice(first.items.length)], hasMore: loaded.hasMore, cursor: loaded.cursor, version: first.version, total: first.total ?? loaded.total };
}

export class PageCache {
  private readonly entries = new Map<string, ListState<Identified>>();
  constructor(private readonly capacity: number) {}

  /** Keeps a list (most recent last; the oldest goes when full). */
  keep(key: string, list: ListState<Identified>) {
    this.entries.delete(key);
    this.entries.set(key, list);
    if (this.entries.size > this.capacity) this.entries.delete(this.entries.keys().next().value as string);
  }

  /**
   * The kept list when `first` (just read from the server) is still how it begins and it holds more; else `first`.
   * The first page's items are the fresh ones from the server; only the pages after it come from the cache.
   */
  restore<T extends Identified>(key: string | null, first: ListState<T>): ListState<T> {
    return withLoadedTail(key ? this.entries.get(key) as ListState<T> | undefined : undefined, first);
  }
}
