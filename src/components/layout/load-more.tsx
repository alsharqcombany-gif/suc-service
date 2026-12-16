"use client";

import { useCallback, useRef, useState, useTransition, type ReactNode } from "react";
import { fill, formatters } from "@/components/fleet/format";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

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
 * - `usePagedList`: the list is unbounded; each click asks the server for the
 *   next page after the last item (keyset cursor), so nothing is fetched twice.
 *   Items are de-duplicated by id.
 */

/** Items per batch on dashboard cards that have no batch size of their own. */
export const DASHBOARD_PAGE_SIZE = 5;

/**
 * Shows `pageSize` items, then `pageSize` more per call to `more()`. When
 * `resetKey` changes (e.g. a search or filter), the list starts again from the
 * first batch, keeping the caller's sorting and filtering.
 */
export function useLoadMore<T>(items: readonly T[], pageSize: number, resetKey: unknown = null) {
  const [state, setState] = useState<{ key: unknown; count: number }>({ key: resetKey, count: pageSize });
  const count = Object.is(state.key, resetKey) ? state.count : pageSize;
  const visible = items.slice(0, count);
  return {
    visible,
    hasMore: items.length > visible.length,
    remaining: Math.max(0, items.length - visible.length),
    total: items.length,
    more: () => setState({ key: resetKey, count: count + pageSize }),
  };
}

export type PageResult<T> = Readonly<{ ok: true; items: readonly T[]; hasMore: boolean } | { ok: false }>;

/**
 * A list read from the server page by page. `initial` is the first page
 * (rendered on the server); `fetchPage(after)` returns the page after the
 * given last item. A newer `initial` (after `router.refresh()`) replaces the
 * list and starts again from the first page.
 */
export function usePagedList<T extends { id: string }>(initial: readonly T[], initialHasMore: boolean, fetchPage: (after: T) => Promise<PageResult<T>>) {
  const [state, setState] = useState<{ source: readonly T[]; items: readonly T[]; hasMore: boolean }>({ source: initial, items: initial, hasMore: initialHasMore });
  const [failed, setFailed] = useState(false);
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);
  // A new server render (refresh after an action) starts the list again.
  const current = state.source === initial ? state : { source: initial, items: initial, hasMore: initialHasMore };

  const more = useCallback(() => {
    const last = current.items.at(-1);
    if (!last || inFlight.current) return;
    inFlight.current = true;
    startTransition(async () => {
      const result = await fetchPage(last).catch((): PageResult<T> => ({ ok: false }));
      inFlight.current = false;
      if (!result.ok) {
        setFailed(true);
        return;
      }
      setFailed(false);
      setState((previous) => {
        const base = previous.source === initial ? previous : { source: initial, items: initial, hasMore: initialHasMore };
        const seen = new Set(base.items.map((item) => item.id));
        return { source: initial, items: [...base.items, ...result.items.filter((item) => !seen.has(item.id))], hasMore: result.hasMore };
      });
    });
  }, [current.items, fetchPage, initial, initialHasMore]);

  return { items: current.items, hasMore: current.hasMore, more, pending, failed };
}

/**
 * The "Load more" button at the end of a card's list. Render it only while
 * more items exist; `shown`/`total` add "Showing 8 of 20" when the total is known.
 */
export function LoadMoreButton({ messages, onClick, pending = false, failed = false, shown, total, controls }: Readonly<{
  messages: Messages;
  onClick: () => void;
  pending?: boolean;
  failed?: boolean;
  /** Already formatted for the locale. */
  shown?: string;
  total?: string;
  /** id of the list the button adds to. */
  controls?: string;
}>) {
  const copy = messages.loadMore;
  return (
    <div className="load-more">
      {shown !== undefined && total !== undefined ? <small className="load-more-count" aria-live="polite">{fill(copy.showing, { shown, total })}</small> : null}
      {failed ? <small className="load-more-error" role="alert">{copy.failed}</small> : null}
      <button type="button" className="btn secondary compact" onClick={onClick} disabled={pending} aria-busy={pending || undefined} aria-controls={controls}>
        {pending ? copy.loading : copy.label}
      </button>
    </div>
  );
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
      {page.hasMore ? <LoadMoreButton messages={messages} onClick={page.more} shown={count(page.visible.length)} total={count(page.total)} controls={id} /> : null}
    </>
  );
}
