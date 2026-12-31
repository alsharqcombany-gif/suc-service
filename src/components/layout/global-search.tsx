"use client";

import type { ContentText } from "@/features/translation/model";
import { createContext, useContext, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useRouter } from "@/components/offline/router";
import { fieldPageTitle } from "@/components/layout/field-page-title";
import { fieldNavigation } from "@/features/field/dashboard";
import { cleanQuery, matchesText, type SearchItem, type SearchKind, type SearchResults } from "@/features/search/model";
import { taskTypeName } from "@/features/work/model";
import { ADMIN_PAGE_KEYS, APPLICATIONS_PAGE_KEYS, DEVELOPER_PAGE_KEYS, FOLLOWUP_PAGE_KEYS, SUPERVISOR_PAGE_KEYS, type Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { isFieldRole, type SystemRoleKey } from "@/lib/roles";
import { READ_TIMEOUT_MS } from "@/lib/http/read-timeout";
import { useContentText } from "@/components/i18n/content-text";

type SearchContext = Readonly<{ locale: Locale; messages: Messages; role: SystemRoleKey }>;
const Context = createContext<SearchContext | null>(null);

/** Set by the shell for the signed-in (or viewed) account; without it the search field is not shown. */
export const GlobalSearchProvider = Context.Provider;

const DELAY_MS = 300;

type Row = Readonly<{ key: string; group: SearchKind | "page"; title: string; note: string; href: string }>;
type Answer = Readonly<{ query: string; results: SearchResults | null }>;

/** The role's own sidebar pages. */
function pagesOf({ messages, role }: SearchContext): { title: string; href: string }[] {
  const names = messages.navigation;
  const page = (key: string, title: string) => ({ title, href: key === "dashboard" || key === "overview" ? "/" : `/${key}` });
  const settings = { title: messages.onboarding.settingsTitle, href: "/account/settings" };
  const profile = { title: messages.onboarding.profileViewTitle, href: "/account/profile" };
  const own = (() => {
    switch (role) {
      case "admin": return [...ADMIN_PAGE_KEYS.map((key) => page(key, names.adminPages[key])), settings];
      case "followup": return [page("dashboard", names.adminPages.dashboard), ...FOLLOWUP_PAGE_KEYS.map((key) => page(key, names.followupPages[key]))];
      case "applications": return [page("dashboard", names.adminPages.dashboard), ...APPLICATIONS_PAGE_KEYS.map((key) => page(key, names.applicationsPages[key]))];
      case "supervisor": return (["dashboard", ...SUPERVISOR_PAGE_KEYS] as const).map((key) => page(key, names.supervisorPages[key]));
      case "developer": return [...DEVELOPER_PAGE_KEYS.map((key) => page(key, names.developerPages[key])), page("communications", names.adminPages.communications), page("support", names.adminPages.support)];
      default: return isFieldRole(role) ? fieldNavigation(role, role).map((key) => page(key, fieldPageTitle(messages, key, role))) : [];
    }
  })();
  return [...own, profile];
}

function toRow(item: SearchItem, { locale, messages }: SearchContext, tx: ContentText): Row {
  const type = item.taskType ? tx(taskTypeName(item.taskType, item.taskTypeNames, locale, messages.monitor.taskTypes)) : null;
  const title = tx(item.title) ?? type ?? messages.search.untitled;
  const note = [
    item.role ? messages.navigation.roles[item.role] : null,
    item.stage ? messages.fleet.stages[item.stage] : null,
    type === title ? null : type,
    ...item.details.map((detail) => tx(detail)),
  ].filter(Boolean).join(" · ");
  return { key: `${item.kind}:${item.id}`, group: item.kind, title, note, href: item.href };
}

/**
 * The global search (user request 2026-12-23): the Admin finds anything, every other role only its own records;
 * the server decides (`features/search`). Each result opens the exact record. Keyboard: arrows, Enter, Escape.
 * `onNavigate` closes the menu or bar the field sits in.
 */
export function GlobalSearch({ onNavigate }: Readonly<{ onNavigate?: () => void }>) {
  const context = useContext(Context);
  return context ? <SearchField context={context} onNavigate={onNavigate} /> : null;
}

function SearchField({ context, onNavigate }: Readonly<{ context: SearchContext; onNavigate?: () => void }>) {
  const tx = useContentText();
  const { messages, role } = context;
  const copy = messages.search;
  const router = useRouter();
  const listId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const query = cleanQuery(text);

  // One request per pause in typing; a newer query aborts the older one, so answers never arrive out of order.
  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    let limit: number | undefined;
    const timer = window.setTimeout(() => {
      limit = window.setTimeout(() => { controller.abort(); setAnswer({ query, results: null }); }, READ_TIMEOUT_MS);
      fetch(`/api/search?q=${encodeURIComponent(query)}`, { signal: controller.signal, cache: "no-store" })
        .then(async (response) => {
          if (!response.ok) throw new Error(String(response.status));
          return (await response.json()) as SearchResults;
        })
        .then((results) => setAnswer({ query, results }), () => { if (!controller.signal.aborted) setAnswer({ query, results: null }); })
        .finally(() => window.clearTimeout(limit));
    }, DELAY_MS);
    return () => { window.clearTimeout(timer); window.clearTimeout(limit); controller.abort(); };
  }, [query, attempt]);

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => { if (!rootRef.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);

  const current = answer !== null && answer.query === query ? answer : null;
  const results = current?.results ?? null;
  const loading = query !== null && current === null;
  const rows = useMemo<Row[]>(() => {
    if (!query) return [];
    const pages = pagesOf(context).filter((page) => matchesText(query, [page.title])).map((page): Row => ({ key: `page:${page.href}`, group: "page", title: page.title, note: "", href: page.href }));
    return [...pages, ...(results?.items ?? []).map((item) => toRow(item, context, tx))];
  }, [context, query, results, tx]);
  const shown = open && query !== null;
  const selected = Math.min(active, rows.length - 1);
  const optionId = (index: number) => `${listId}-${index}`;

  function change(value: string) {
    setText(value);
    setActive(0);
    setOpen(true);
  }

  function go(row: Row) {
    setText("");
    setOpen(false);
    onNavigate?.();
    router.push(row.href);
  }

  function move(step: number) {
    if (rows.length === 0) return;
    const next = (selected + step + rows.length) % rows.length;
    setActive(next);
    document.getElementById(optionId(next))?.scrollIntoView({ block: "nearest" });
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    // Enter that only confirms a composed character (input methods) is not a choice.
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (!query) return;
      event.preventDefault();
      if (shown) move(event.key === "ArrowDown" ? 1 : -1);
      else setOpen(true);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (shown && rows[selected]) go(rows[selected]);
      else setOpen(true);
    } else if (event.key === "Escape" && text) {
      // The first Escape clears the search; only the next one closes the menu around it.
      event.preventDefault();
      event.nativeEvent.stopImmediatePropagation();
      setText("");
      setOpen(false);
    }
  }

  const kindNames = (kinds: readonly SearchKind[]) => new Intl.ListFormat(context.locale).format(kinds.map((kind) => copy.kinds[kind]));

  return (
    <div className="global-search-wrap" ref={rootRef}>
      <label className="intro-search-box">
        <span className="sr-only">{copy.placeholders[role]}</span>
        <input
          ref={inputRef}
          type="text"
          inputMode="search"
          enterKeyHint="search"
          autoComplete="off"
          spellCheck={false}
          maxLength={80}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={shown}
          aria-controls={shown ? listId : undefined}
          aria-activedescendant={shown && rows.length > 0 ? optionId(selected) : undefined}
          placeholder={copy.placeholders[role]}
          title={text ? undefined : copy.placeholders[role]}
          value={text}
          onChange={(event) => change(event.currentTarget.value)}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
        />
        <button
          type="button"
          aria-label={text ? copy.clear : messages.headerControls.searchButton}
          title={text ? copy.clear : messages.headerControls.searchButton}
          onClick={() => { if (text) change(""); inputRef.current?.focus(); }}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            {text ? <path d="M6 6l12 12M18 6 6 18" /> : <><circle cx="11" cy="11" r="7" /><path d="m16 16 4 4" /></>}
          </svg>
        </button>
      </label>
      {shown ? (
        <div className="global-search-panel" aria-busy={loading || undefined}>
          <div role="listbox" id={listId} aria-label={copy.results}>
            {rows.map((row, index) => (
              <div key={row.key} role="presentation">
                {index === 0 || rows[index - 1].group !== row.group ? <p className="global-search-group" role="presentation">{copy.kinds[row.group]}</p> : null}
                <div
                  id={optionId(index)}
                  role="option"
                  aria-selected={index === selected}
                  className={`global-search-option${index === selected ? " is-active" : ""}`}
                  onPointerMove={() => { if (index !== selected) setActive(index); }}
                  onClick={() => go(row)}
                >
                  <strong><bdi>{row.title}</bdi></strong>
                  {row.note ? <small><bdi>{row.note}</bdi></small> : null}
                </div>
              </div>
            ))}
          </div>
          <div role="status">
            {loading ? <p className="global-search-state">{copy.loading}</p> : null}
            {results && rows.length === 0 && results.failed.length === 0 ? <p className="global-search-state">{copy.empty.replace("{query}", query)}</p> : null}
            {results && results.failed.length > 0 ? <p className="global-search-state">{copy.partial.replace("{kinds}", kindNames(results.failed))}</p> : null}
            {results && results.more.length > 0 ? <p className="global-search-state">{copy.more} ({kindNames(results.more)})</p> : null}
          </div>
          {current && !results ? (
            <p className="global-search-state" role="alert">{copy.error} <button type="button" className="btn secondary compact" onClick={() => { setAnswer(null); setAttempt((value) => value + 1); }}>{messages.headerControls.searchButton}</button></p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
