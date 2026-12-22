"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition, type ReactNode, type RefObject } from "react";
import { fill, formatters } from "@/components/fleet/format";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { appendPage, PageCache, withLoadedTail, type Identified, type ListState } from "@/lib/paged-list";

/**
 * Progressive loading for dashboard cards (user request 2026-12-16).
 *
 * A card first shows `pageSize` items; "Load more" adds another `pageSize`
 * each time until every item is shown, then the button disappears. The card
 * keeps its own height cap and vertical scroll, so new items are reached by
 * scrolling inside it. Two sources:
 *
 * - `useLoadMore`: the list is already on the client because the page needs
 *   all of it anyway (counts, filters, summaries). Only the shown rows grow.
 * - `usePagedList`: the list is unbounded; the server renders only the first
 *   page and each click asks it for the next page after the last item (keyset
 *   cursor), so nothing is fetched upfront or twice (2026-12-17).
 */

/**
 * The first batch fitted to the card (user request 2026-12-17, system-wide): before "Load more" is first used,
 * a card whose first batch would run under the "Load more" bar shows only the items that fit above it, so the
 * bar takes the place of the next item instead of covering it. `LoadMoreButton` measures; the hook trims.
 * - `active`: the card may still be fitted (no "Load more" yet).
 * - `trimmed`: items are held back now.
 * - `visible`: items shown now (the measure is skipped when the list's elements are not one per item).
 * - `apply(count)`: show `count` items of the first batch; null shows the whole batch again (to measure anew).
 * - `grow()`: the first batch leaves room for at least one more item above the bar (user report 2026-12-19: a
 *   gap before "Load more" in a card of fixed height): add the next batch (read from the server when needed),
 *   which is then trimmed to what fits. Does nothing when there is nothing more.
 */
export type LoadMoreFit = Readonly<{ active: boolean; trimmed: boolean; visible: number; apply: (count: number | null) => void; grow: () => void }>;

/** One empty list, so an empty card keeps the same items between renders. */
const NONE: readonly never[] = [];

type FitState = Readonly<{ key: unknown; count: number | null; done: boolean }>;

/** Items per batch on dashboard cards that have no batch size of their own. */
export const DASHBOARD_PAGE_SIZE = 5;

/**
 * Rows per batch in a page's own full-width register (`Card kind="page"`: fleet log, worker directory,
 * notifications, workshop directory…). The page scrolls, so a batch is a screenful or two, not a card's worth
 * (UI review 2026-12-22: registers drew every row at once, e.g. 133 vehicles or 548 cards in one table).
 */
export const REGISTER_PAGE_SIZE = 20;

/**
 * Shows `pageSize` items, then `pageSize` more per call to `more()`. When
 * `resetKey` changes (e.g. a search or filter), the list starts again from the
 * first batch, keeping the caller's sorting and filtering.
 */
export function useLoadMore<T>(items: readonly T[], pageSize: number, resetKey: unknown = null, reveal = -1) {
  // `count`: items of the first batch (grown to fill the card) or, once "Load more" was used (`clicked`), shown.
  type State = { key: unknown; count: number; fitted: number | null; clicked: boolean };
  const start = (): State => ({ key: resetKey, count: pageSize, fitted: null, clicked: false });
  const [state, setState] = useState<State>(start);
  const current = Object.is(state.key, resetKey) ? state : start();
  // `reveal`: the index of an item a direct link points to (2026-12-17); the batches it falls in are shown.
  const revealed = reveal >= 0 && Number.isFinite(pageSize) ? Math.ceil((reveal + 1) / pageSize) * pageSize : 0;
  // Fitting applies to the first batch only (before "Load more" is used), unless an item further down is revealed.
  const firstBatch = !current.clicked && revealed <= current.count;
  const fitted = firstBatch && current.fitted !== null ? Math.max(Math.min(current.fitted, current.count), reveal + 1) : null;
  const count = fitted ?? Math.max(current.count, revealed);
  const visible = items.slice(0, count);
  const base = (previous: State) => (Object.is(previous.key, resetKey) ? previous : start());
  return {
    visible,
    hasMore: items.length > visible.length,
    remaining: Math.max(0, items.length - visible.length),
    total: items.length,
    more: () => setState({ key: resetKey, count: count + pageSize, fitted: null, clicked: true }),
    fit: {
      active: firstBatch && Number.isFinite(pageSize),
      trimmed: firstBatch && current.fitted !== null && current.fitted < Math.min(current.count, items.length),
      visible: visible.length,
      apply: (fitted: number | null) => setState((previous) => {
        const now = base(previous);
        return now.clicked || now.fitted === fitted ? now : { ...now, fitted };
      }),
      grow: () => setState((previous) => {
        const now = base(previous);
        return now.clicked || now.fitted !== null || now.count >= items.length ? now : { ...now, count: now.count + pageSize };
      }),
    } satisfies LoadMoreFit,
  };
}

type Fit = Readonly<{ source: unknown; count: number; phase: "grow" | "shrink" | "done"; height: number; batches: number }>;

/**
 * Like `useLoadMore`, but the batch is as many items as the card shows without scrolling (user request
 * 2026-12-17): the card fills with items, and the item that would make it scroll is replaced by the
 * "Load more" bar. For cards whose height is set by the layout (e.g. a neighbouring card), not by a cap.
 *
 * `scrollRef` is the element that scrolls (the card). The count is found before paint, one item at a
 * time, and found again when the card's height changes, until "Load more" is first used.
 */
export function useFittedLoadMore<T>(items: readonly T[], scrollRef: RefObject<HTMLElement | null>, minimum = 1) {
  const fresh = (height = 0): Fit => ({ source: items, count: minimum, phase: "grow", height, batches: 0 });
  const [stored, setFit] = useState<Fit>(fresh);
  const fit = stored.source === items ? stored : fresh(stored.height);
  const shown = Math.min(items.length, fit.count * (fit.batches + 1));

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element || fit.phase === "done") return;
    const overflows = element.scrollHeight > element.clientHeight + 1;
    if (fit.phase === "grow") {
      if (overflows) setFit({ ...fit, phase: fit.count > minimum ? "shrink" : "done", count: Math.max(minimum, fit.count - 1), height: element.clientHeight });
      else if (fit.count < items.length) setFit({ ...fit, count: fit.count + 1 });
      else setFit({ ...fit, phase: "done", height: element.clientHeight });
    } else {
      // Dropping an item may bring the bar in; keep dropping until nothing scrolls.
      if (overflows && fit.count > minimum) setFit({ ...fit, count: fit.count - 1, height: element.clientHeight });
      else setFit({ ...fit, phase: "done", height: element.clientHeight });
    }
  }, [fit, items.length, minimum, scrollRef]);

  // A new card height (window resize, the neighbouring card changed) fits again, until "Load more" is used.
  useEffect(() => {
    const element = scrollRef.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      setFit((previous) => previous.phase === "done" && previous.batches === 0 && Math.abs(element.clientHeight - previous.height) > 1
        ? { ...previous, count: minimum, phase: "grow" }
        : previous);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [scrollRef, minimum]);

  return {
    visible: items.slice(0, shown),
    hasMore: items.length > shown,
    remaining: Math.max(0, items.length - shown),
    total: items.length,
    more: () => setFit({ ...fit, phase: "done", batches: fit.batches + 1 }),
  };
}

/** `total`: how many items the whole list holds, when the server counts them (with a first page). */
export type PageResult<T> = Readonly<{ ok: true; items: readonly T[]; hasMore: boolean; cursor?: string | null; total?: number | null } | { ok: false }>;

/** Pages already loaded, for this browser tab (see `PageCache`). */
const pageCache = new PageCache(24);

type Entry<T> = ListState<T> & Readonly<{ stale?: boolean }>;
type Request = Readonly<{ first: boolean; background: boolean }>;

/**
 * A list read from the server page by page (keyset cursor: the last item shown, or the `cursor`
 * the server gave), so nothing is fetched twice and nothing is fetched before it is asked for.
 *
 * - `initial`/`initialHasMore`/`initialCursor`: the first page, rendered on the server for `initialKey`.
 * - `filterKey`: the filter the card shows now (e.g. branch and period). A filter without a page
 *   yet reads its first page (`fetchPage(null, key)`); one already read is shown again as it was.
 * - A newer `initial` (after `router.refresh()`, e.g. following a change) replaces every list:
 *   that is how changes reach the card (cache invalidation). The list shown keeps its items on
 *   screen while its new first page is read (no empty state or spinner between the two).
 * - Pages after the first are kept across a refresh only with `cacheKey` (append-only feeds; also
 *   kept for the tab, see `PageCache`) or `version` (a value of the server render that changes
 *   whenever a page already loaded may have changed; pages are kept while it is the same), and only
 *   while the new first page is still how the list begins; otherwise the list starts again.
 *
 * One request at a time per filter; items are de-duplicated by id. A late answer for a filter
 * that is no longer shown is kept for it, never shown under another filter.
 */
export function usePagedList<T extends Identified>({ initial, initialHasMore, initialCursor, initialTotal, fetchPage, filterKey = "", initialKey = filterKey, cacheKey, version }: Readonly<{
  initial: readonly T[];
  initialHasMore: boolean;
  initialCursor?: string | null;
  /** How many items the first page's list holds in all, when the server counted them. */
  initialTotal?: number | null;
  fetchPage: (after: T | null, key: string, cursor?: string | null) => Promise<PageResult<T>>;
  filterKey?: string;
  initialKey?: string;
  cacheKey?: string;
  version?: string;
}>) {
  // The latest fetch function, so the reads below do not start again when a caller passes a new one.
  const fetchRef = useRef(fetchPage);
  useEffect(() => { fetchRef.current = fetchPage; });
  const tailKept = Boolean(cacheKey) || version !== undefined;
  const storeKey = useCallback((key: string) => (cacheKey ? `${cacheKey}|${key}` : null), [cacheKey]);
  /** A fresh first page, with the pages loaded after it when they may be kept. */
  const firstPage = useCallback((key: string, loaded: ListState<T> | undefined, read: ListState<T>): ListState<T> => {
    const first = { ...read, version };
    if (!tailKept) return first;
    return loaded ? withLoadedTail(loaded, first) : pageCache.restore(storeKey(key), first);
  }, [tailKept, storeKey, version]);
  /** The lists after a server render: its first page for `initialKey`; every other list shown as it was until re-read. */
  const seed = useCallback((previous?: ReadonlyMap<string, Entry<T>>) => {
    const lists = new Map<string, Entry<T>>();
    for (const [key, list] of previous ?? []) if (key !== initialKey) lists.set(key, { ...list, stale: true });
    lists.set(initialKey, firstPage(initialKey, previous?.get(initialKey), { items: initial, hasMore: initialHasMore, cursor: initialCursor, total: initialTotal }));
    return lists;
  }, [initial, initialHasMore, initialCursor, initialTotal, initialKey, firstPage]);
  const [state, setState] = useState(() => ({ source: initial, lists: seed() }));
  const [failed, setFailed] = useState(false);
  const [pending, startTransition] = useTransition();
  const [, startBackground] = useTransition();
  const inFlight = useRef(new Set<string>());
  // The newest server render: an answer to a request made before it is dropped (it may not follow on).
  const latest = useRef(initial);
  useEffect(() => { latest.current = initial; }, [initial]);
  // A new server render starts every list again from its first page.
  const lists = state.source === initial ? state.lists : seed(state.lists);
  const current = lists.get(filterKey);
  // The first page fitted to the card (see `LoadMoreFit`), per filter, until "Load more" is used.
  const [fitState, setFitState] = useState<FitState>({ key: filterKey, count: null, done: false });
  const fitNow: FitState = fitState.key === filterKey ? fitState : { key: filterKey, count: null, done: false };

  const load = useCallback((key: string, after: T | null, cursor: string | null | undefined, request: Request) => {
    if (inFlight.current.has(key)) return;
    inFlight.current.add(key);
    (request.background ? startBackground : startTransition)(async () => {
      const result = await fetchRef.current(request.first ? null : after, key, request.first ? undefined : cursor).catch((): PageResult<T> => ({ ok: false }));
      inFlight.current.delete(key);
      // A list re-read in the background keeps its items when that fails (the page shows its own error).
      if (!result.ok) {
        if (!request.background) setFailed(true);
        return;
      }
      if (!request.background) setFailed(false);
      setState((previous) => {
        if (latest.current !== initial) return previous;
        const base = previous.source === initial ? previous.lists : seed(previous.lists);
        const existing = base.get(key);
        const page: ListState<T> = { items: result.items, hasMore: result.hasMore, cursor: result.cursor, total: result.total };
        const unchanged = previous.source === initial ? previous : { source: initial, lists: base };
        // A first page answers for a filter that has none yet, or one shown from before a refresh;
        // more pages extend the list they followed.
        if (request.first ? existing && !existing.stale : !existing || existing.stale) return unchanged;
        const next = new Map(base);
        next.set(key, request.first ? firstPage(key, existing, page) : appendPage(existing!, page));
        return { source: initial, lists: next };
      });
    });
  }, [initial, seed, firstPage]);

  // A filter shown for the first time reads its first page; one shown from before a refresh re-reads it.
  const missing = current === undefined;
  const stale = current?.stale === true;
  useEffect(() => {
    if (missing) load(filterKey, null, undefined, { first: true, background: false });
    else if (stale) load(filterKey, null, undefined, { first: true, background: true });
  }, [missing, stale, filterKey, load]);

  // Keep what was loaded, for the next time the card is shown.
  useEffect(() => {
    if (!cacheKey) return;
    for (const [key, list] of state.lists) pageCache.keep(`${cacheKey}|${key}`, list);
  }, [cacheKey, state.lists]);

  /**
   * The next page; when the filter's first page failed, that page again (also for a list shown from
   * before a refresh whose re-read failed: its loaded pages stay when nothing changed, see `version`).
   */
  const more = useCallback(() => {
    setFitState({ key: filterKey, count: null, done: true });
    // Held-back items of the last page: showing them is all there is to do.
    if (current && !current.stale && !current.hasMore) return;
    if (!current || current.stale) load(filterKey, null, undefined, { first: true, background: false });
    else if (current.cursor) load(filterKey, current.items.at(-1) ?? null, current.cursor, { first: false, background: false });
    else if (current.items.length > 0) load(filterKey, current.items.at(-1)!, undefined, { first: false, background: false });
  }, [current, filterKey, load]);

  const loaded = current?.items ?? NONE;
  const fitted = !fitNow.done && fitNow.count !== null && fitNow.count < loaded.length ? fitNow.count : null;
  const items = useMemo(() => (fitted === null ? loaded : loaded.slice(0, fitted)), [loaded, fitted]);
  return {
    items,
    /** How many items the list holds in all; null when the server does not count them. */
    total: current?.total ?? null,
    hasMore: (current?.hasMore ?? false) || items.length < loaded.length,
    more,
    fit: {
      active: !fitNow.done,
      trimmed: fitted !== null,
      visible: items.length,
      apply: (count: number | null) => setFitState((previous) => {
        const base = previous.key === filterKey ? previous : { key: filterKey, count: null, done: false };
        return base.done || base.count === count ? base : { ...base, count };
      }),
      // Room left under the first page: read the next one now (once; it is then trimmed to what fits).
      grow: () => {
        if (fitNow.done || fitNow.count !== null || !current || current.stale || !current.hasMore) return;
        load(filterKey, current.items.at(-1) ?? null, current.cursor, { first: false, background: true });
      },
    } satisfies LoadMoreFit,
    /** A request is under way (the card shows a spinner; the rest of the page stays usable). */
    pending,
    failed,
    /** The filter's first page is still being read (nothing to show yet). */
    loading: missing,
  };
}

/**
 * The "Load more" button at the end of a card's list. Render it only while
 * more items exist; `shown`/`total` add "Showing 8 of 20" when the total is known.
 */
export function LoadMoreButton({ messages, onClick, pending = false, failed = false, shown, total, controls, fit }: Readonly<{
  messages: Messages;
  onClick: () => void;
  pending?: boolean;
  failed?: boolean;
  /** Already formatted for the locale. */
  shown?: string;
  total?: string;
  /** id of the list the button adds to. */
  controls?: string;
  /** The hook's `fit`: the first batch then shows only the items that fit above this bar. */
  fit?: LoadMoreFit;
}>) {
  const copy = messages.loadMore;
  const bar = useRef<HTMLDivElement>(null);
  const fitRef = useRef(fit);
  useLayoutEffect(() => { fitRef.current = fit; });

  // Measured before paint after every render while the card may still be fitted; the list's own size
  // (e.g. a tab shown) and the window's size measure again.
  const measure = useCallback(() => {
    const current = fitRef.current;
    const element = bar.current;
    if (!current?.active || current.trimmed || !element) return;
    const result = fittedCount(element, controls, current.visible);
    if (result === "room") current.grow();
    else if (result !== null) current.apply(result);
  }, [controls]);
  useLayoutEffect(measure);
  // The card keeps its fixed "can grow" height after the last batch, when this bar is gone (globals.css › Cards).
  useLayoutEffect(() => { bar.current?.closest(".panel")?.setAttribute("data-grows", ""); }, []);
  useEffect(() => {
    const list = listOf(bar.current, controls);
    const onResize = () => { const current = fitRef.current; if (current?.active && current.trimmed) current.apply(null); else measure(); };
    window.addEventListener("resize", onResize);
    const observer = list && typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => measure()) : null;
    if (list) observer?.observe(list);
    return () => { window.removeEventListener("resize", onResize); observer?.disconnect(); };
  }, [controls, measure]);

  return (
    <div className="load-more" ref={bar}>
      {shown !== undefined && total !== undefined ? <small className="load-more-count" aria-live="polite">{fill(copy.showing, { shown, total })}</small> : null}
      {failed ? <small className="load-more-error" role="alert">{copy.failed}</small> : null}
      <button type="button" className="btn secondary compact" onClick={onClick} disabled={pending} aria-busy={pending || undefined} aria-controls={controls}>
        {pending ? <><span className="load-more-spinner" aria-hidden="true" />{copy.loading}</> : copy.label}
      </button>
    </div>
  );
}

/** The list a "Load more" bar adds to: its `controls` element, else the element just before the bar. */
function listOf(bar: HTMLElement | null, controls: string | undefined): HTMLElement | null {
  if (!bar) return null;
  const byId = controls ? bar.ownerDocument.getElementById(controls) : null;
  return byId ?? (bar.previousElementSibling instanceof HTMLElement ? bar.previousElementSibling : null);
}

/**
 * How many of the list's items end above the bar in the card's scroll area, when fewer than all of them
 * do; "room" when all of them fit and another item of the same height would too (a gap above the bar);
 * null when everything fits snugly, the card does not scroll, or the list's elements are not one per item.
 */
function fittedCount(bar: HTMLElement, controls: string | undefined, visible: number): number | "room" | null {
  const list = listOf(bar, controls);
  if (!list) return null;
  const items = Array.from(list.children).filter((child) => !(child as HTMLElement).hidden);
  if (items.length !== visible || items.length < 1) return null;
  // The nearest element that scrolls vertically, within the card.
  const card = list.closest(".panel");
  let scroller: HTMLElement | null = null;
  for (let node: HTMLElement | null = list.parentElement; node; node = node.parentElement) {
    const overflowY = getComputedStyle(node).overflowY;
    if (overflowY === "auto" || overflowY === "scroll") { scroller = node; break; }
    if (node === card || !card) break;
  }
  if (!scroller || scroller.clientHeight === 0) return null;
  if (scroller.scrollHeight <= scroller.clientHeight + 1) {
    // Nothing scrolls: is there room for one more item between the last one and the bar?
    if (!scroller.contains(bar)) return null;
    const last = items[items.length - 1].getBoundingClientRect();
    const gap = bar.getBoundingClientRect().top - last.bottom;
    return last.height > 0 && gap >= last.height ? "room" : null;
  }
  if (items.length < 2) return null;
  const box = scroller.getBoundingClientRect();
  // A bar pinned inside the scroll area covers its bottom edge.
  const covered = scroller.contains(bar) ? bar.getBoundingClientRect().height : 0;
  const limit = box.top + scroller.clientTop + scroller.clientHeight - covered + scroller.scrollTop;
  let count = 0;
  for (const item of items) {
    if (item.getBoundingClientRect().bottom + scroller.scrollTop <= limit + 0.5) count += 1;
    else break;
  }
  return count < items.length ? Math.max(1, count) : null;
}

/**
 * Server-rendered rows shown in batches: pass the rows (each with its own
 * key) as children; the first `pageSize` show, "Load more" adds as many again.
 */
export function ProgressiveList({ children, pageSize, locale, messages, className, id }: Readonly<{
  children: readonly ReactNode[];
  pageSize: number;
  locale: Locale;
  messages: Messages;
  className?: string;
  id: string;
}>) {
  const page = useLoadMore(children, pageSize);
  const count = formatters(locale).number;
  return (
    <>
      <div className={className} id={id}>{page.visible}</div>
      {page.hasMore ? <LoadMoreButton messages={messages} onClick={page.more} shown={count(page.visible.length)} total={count(page.total)} controls={id} fit={page.fit} /> : null}
    </>
  );
}
