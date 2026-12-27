"use client";

import { createContext, useCallback, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { getDirection, type Locale } from "@/i18n/config";
import { guessLocale, LOOKUP_MAX, needsLookup, normalizeContent, type ContentText, type TranslationDictionary } from "@/features/translation/model";

/**
 * What people typed, in the reader's language. Records keep their original text everywhere in the app; only the moment
 * of showing it goes through `useContentText()`:
 *
 *   const tx = useContentText();
 *   <h3>{tx(branch.name)}</h3>
 *
 * Never use it for a field's value, a comparison or anything sent to the server: those need the original.
 * A text without a translation yet is shown as typed and replaced as soon as its translation is ready.
 */

/** Asked again while a translation is being made; then the original stays until the next visit. */
const RETRY_MS = [2_500, 5_000, 10_000, 20_000];
const CACHE_MAX = 5_000;

class ContentStore {
  private readonly found = new Map<string, string>();
  /** Texts asked about already: how many times without an answer. */
  private readonly asked = new Map<string, number>();
  private wanted = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private version = 0;

  /** `known`: texts the app itself stores in one language and translates in its dictionaries. */
  constructor(readonly locale: Locale, known: TranslationDictionary = {}) {
    for (const [text, translation] of Object.entries(known)) this.found.set(text, translation);
  }

  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = () => this.version;
  private changed() { this.version += 1; for (const listener of this.listeners) listener(); }

  /** Takes translations that came with the page. Called while rendering, so it tells nobody. */
  seed(dictionary: TranslationDictionary): boolean {
    let isNew = false;
    for (const [text, translation] of Object.entries(dictionary)) {
      if (this.found.get(text) === translation) continue;
      this.found.set(text, translation);
      isNew = true;
    }
    return isNew;
  }

  announce() { this.changed(); }

  read(text: string): string {
    const key = normalizeContent(text);
    const known = this.found.get(key);
    if (known !== undefined) return known;
    if (!this.asked.has(key) && needsLookup(key, this.locale)) this.wanted.add(key);
    return text;
  }

  /** Asks for the texts read since the last call, together. */
  flush(delay = 40) {
    if (this.timer || this.wanted.size === 0) return;
    this.timer = setTimeout(() => { this.timer = null; void this.load(); }, delay);
  }

  private async load() {
    const texts = [...this.wanted].slice(0, LOOKUP_MAX);
    for (const text of texts) { this.wanted.delete(text); this.asked.set(text, this.asked.get(text) ?? 0); }
    if (texts.length === 0) return;
    if (this.asked.size > CACHE_MAX) this.asked.clear();
    // Under `/view` the referrer tells the server which account is being viewed, as for every other request.
    const answer = await fetch("/api/translations", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ locale: this.locale, texts }) })
      .then((response) => (response.ok ? (response.json() as Promise<{ dictionary: TranslationDictionary; pending: string[] }>) : null))
      .catch(() => null);
    this.flush();
    // Not answered (offline, signed out): the originals stay, and the next page asks again.
    if (!answer) { for (const text of texts) this.asked.delete(text); return; }
    if (this.seed(answer.dictionary)) this.changed();
    const round = Math.max(0, ...answer.pending.map((text) => this.asked.get(text) ?? 0));
    if (answer.pending.length === 0 || round >= RETRY_MS.length) return;
    setTimeout(() => {
      for (const text of answer.pending) { this.asked.set(text, round + 1); this.wanted.add(text); }
      this.flush(0);
    }, RETRY_MS[round]);
  }
}

const ContentContext = createContext<ContentStore | null>(null);
const NO_SUBSCRIPTION = () => () => {};
const ZERO = () => 0;

/** Holds the translations of one reader's language; around the whole app (`app/[locale]/layout.tsx`). */
export function ContentTextProvider({ locale, known, children }: Readonly<{ locale: Locale; known?: TranslationDictionary; children: ReactNode }>) {
  const [store] = useState(() => new ContentStore(locale, known));
  return <ContentContext.Provider value={store}>{children}</ContentContext.Provider>;
}

/** Translations the server sent with this part of the page, known before anything inside it renders. */
export function ContentTextSeed({ dictionary, children }: Readonly<{ dictionary: TranslationDictionary; children: ReactNode }>) {
  const store = useContext(ContentContext);
  const isNew = store?.seed(dictionary) ?? false;
  // Parts already on the page (the header, a list beside this one) may show the same texts.
  useEffect(() => { if (isNew) store?.announce(); }, [isNew, store]);
  return <>{children}</>;
}

/** `tx(text)`: a text a person typed, in the reader's language, or as typed while there is no translation. */
export function useContentText(): ContentText {
  const store = useContext(ContentContext);
  const version = useSyncExternalStore(store?.subscribe ?? NO_SUBSCRIPTION, store?.snapshot ?? ZERO, store?.snapshot ?? ZERO);
  useEffect(() => { store?.flush(); });
  // A new function for each version, so memoized lists follow.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const read = useCallback((text: string | null | undefined) => (text == null ? text : store ? store.read(text) : text), [store, version]);
  return read as ContentText;
}

/** The same as an element, for Server Components and shared components without hooks: `<UserText text={trip.destination} />`. */
export function UserText({ text }: Readonly<{ text: string | null | undefined }>) {
  return <>{useContentText()(text)}</>;
}

/**
 * A message people wrote to each other: the original stays as written, with its translation under it. The bubble keeps
 * its own markup for the original (`children`).
 */
export function TranslatedMessage({ text, label, children }: Readonly<{ text: string | null | undefined; label: string; children: ReactNode }>) {
  const tx = useContentText();
  const translation = tx(text);
  const store = useContext(ContentContext);
  if (!text || !translation || translation === text || !store) return <>{children}</>;
  return (
    <>
      <span className="message-original" dir="auto" lang={guessLocale(text) ?? undefined}>{children}</span>
      <span className="message-translation" lang={store.locale} dir={getDirection(store.locale)}>
        <span className="message-translation-label">{label}</span>
        {translation}
      </span>
    </>
  );
}
