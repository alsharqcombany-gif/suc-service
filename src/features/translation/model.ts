import { isLocale, locales, type Locale } from "../../i18n/config";

/**
 * Rules of the automatic translation of what people type (user request 2026-12-27). Pure: used by the server, the
 * browser and the tests. The first three functions mirror SQL functions of the same purpose in
 * `supabase/migrations/20261227120000_content_translation.sql`; a difference would only leave a text untranslated.
 */

/** Longest text that is translated. */
export const TEXT_MAX = 5000;
/** Most texts one lookup may ask for (SQL `translation_lookup` allows 2000). */
export const LOOKUP_MAX = 500;
/** Google's recommended size of one request, in characters, and the most texts it accepts in one (128). */
export const REQUEST_CHARS = 5000;
export const REQUEST_ITEMS = 100;

/** SQL `translation_normalize`. */
export function normalizeContent(text: string): string {
  return text.replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, "");
}

const NOT_WORDS = /(https?:\/\/\S+|\S+@\S+|\S*[0-9٠-٩۰-۹]\S*)/g;
const WORD = /[A-Za-z\u00C0-\u024F\u02B0-\u04FF\u0610-\u061A\u0620-\u065F\u066E-\u06D3\u06D5-\u06EF\u06FA-\u06FF\u0900-\u0963\u0971-\u0E4E\u3040-\u9FFF\uAC00-\uD7AF]{2,}/;

/** SQL `translation_wanted`: words, not numbers, codes, links, emails, plates or the app's own keys and figures. */
export function isTranslatable(text: string): boolean {
  const value = normalizeContent(text);
  if (value.length < 2 || [...value].length > TEXT_MAX) return false;
  if (/^[a-z_]+(:[a-z_]+)+$/.test(value) || /^[a-z]+(_[a-z0-9]+)+$/.test(value) || /^[{[][\s\S]*[}\]]$/.test(value)) return false;
  return WORD.test(value.replace(NOT_WORDS, " "));
}

/** SQL `translation_guess`: the language the letters prove, else null. */
export function guessLocale(text: string): Locale | null {
  const count = (pattern: RegExp) => text.match(pattern)?.length ?? 0;
  const devanagari = count(/[ऀ-ॿ]/g);
  const arabic = count(/[ؠ-يٮ-ۓ]/g);
  const latin = count(/[A-Za-zÀ-ɏ]/g);
  if (devanagari > arabic && devanagari > latin) return "hi";
  if (arabic > devanagari && arabic >= latin) {
    if (/[ٹڈڑںھہۂۃےۓ]/.test(text)) return "ur";
    if (/[پچژکگی]/.test(text)) return null;
    return "ar";
  }
  return null;
}

/** Whether a reader of `locale` may need a translation of `text`; decides what is looked up. */
export function needsLookup(text: string, locale: Locale): boolean {
  return guessLocale(text) !== locale && isTranslatable(text);
}

/** Never looked into: the app's own dictionaries, and React's internals. */
const SKIPPED = /(messages|copy|labels)$|^(permissions|ref|_owner|_store)$/i;
/** Never a text somebody typed when it is a string (a `state` that is an object may still hold records). */
const SKIPPED_STRINGS = new Set(["locale", "className", "id", "href", "key", "email", "phone", "role", "status", "kind", "stage", "priority", "level", "type", "state", "variant", "mode", "section"]);
const MAX_NODES = 60_000;

/**
 * Every text in the data of a page (records, lists, or React elements with their props) that a reader of `locale` may
 * need translated. Values are only collected here, never changed.
 */
export function collectTexts(data: unknown, locale: Locale, limit = 2000): string[] {
  const found = new Set<string>();
  const seen = new Set<object>();
  const waiting: unknown[] = [data];
  for (let visited = 0; waiting.length > 0 && found.size < limit && visited < MAX_NODES; visited += 1) {
    const value = waiting.pop();
    if (typeof value === "string") {
      if (needsLookup(value, locale)) found.add(normalizeContent(value));
    } else if (value && typeof value === "object" && !seen.has(value)) {
      seen.add(value);
      if (Array.isArray(value)) waiting.push(...value);
      else if (value instanceof Map) waiting.push(...value.values());
      else if (value instanceof Set) waiting.push(...value);
      else if (value instanceof Promise || value instanceof Date) continue;
      else for (const [key, item] of Object.entries(value)) if (!SKIPPED.test(key) && typeof item !== "function" && !(typeof item === "string" && SKIPPED_STRINGS.has(key))) waiting.push(item);
    }
  }
  return [...found];
}

export type TranslationDictionary = Readonly<Record<string, string>>;

/** The text in the reader's language, or the original when there is no translation (yet). */
export function translateWith(dictionary: Readonly<{ get(text: string): string | undefined }>, text: string): string {
  const key = normalizeContent(text);
  return dictionary.get(key) ?? text;
}

export type ContentText = {
  (text: string): string;
  (text: string | null): string | null;
  (text: string | undefined): string | undefined;
  (text: string | null | undefined): string | null | undefined;
};

/** Filters and searches match both the text as typed and what the reader sees. */
export const AS_TYPED = ((text: string | null | undefined) => text) as ContentText;
export function inBothLanguages(text: string | null | undefined, tx: ContentText): string {
  const translated = tx(text);
  return !text ? "" : translated && translated !== text ? `${text} ${translated}` : text;
}

// ── Requests to Google ──────────────────────────────────────────────────────

export type Job = Readonly<{ text_id: number; locale: Locale; source: string; source_locale: string | null }>;

/** Jobs of one request share the target language and the source language (or that it is unknown). */
export function groupJobs(jobs: readonly Job[]): Job[][] {
  const groups = new Map<string, Job[][]>();
  for (const job of jobs) {
    const key = `${job.source_locale ?? "?"}>${job.locale}`;
    const lists = groups.get(key) ?? groups.set(key, [[]]).get(key)!;
    let list = lists[lists.length - 1];
    const size = list.reduce((sum, item) => sum + item.source.length, 0);
    if (list.length >= REQUEST_ITEMS || (list.length > 0 && size + job.source.length > REQUEST_CHARS)) lists.push((list = []));
    list.push(job);
  }
  return [...groups.values()].flat();
}

export type Failure = Readonly<{
  code: string;
  /** Trying the same text again cannot help. */
  permanent: boolean;
  /** The service itself is not available to us: stop sending for this long. */
  pauseSeconds: number;
}>;

/**
 * What an answer of the Translation API means. A used-up quota is 403 ("Daily Limit Exceeded", "User Rate Limit
 * Exceeded") or 429; a refused or missing key is 400 API_KEY_INVALID, 401 or another 403.
 */
export function classifyFailure(status: number, body: string): Failure {
  if (status === 429 || (status === 403 && /user rate limit|rateLimitExceeded/i.test(body))) return { code: "rate_limited", permanent: false, pauseSeconds: 90 };
  if (status === 403 && /daily limit|dailyLimitExceeded|quota/i.test(body)) return { code: "quota_exceeded", permanent: false, pauseSeconds: 3600 };
  if (status === 401 || status === 403 || (status === 400 && /API[_ ]key/i.test(body))) return { code: "key_refused", permanent: false, pauseSeconds: 900 };
  if (status === 0) return { code: "unreachable", permanent: false, pauseSeconds: 0 };
  if (status >= 500 || status === 408) return { code: `http_${status}`, permanent: false, pauseSeconds: 0 };
  return { code: `http_${status}`, permanent: true, pauseSeconds: 0 };
}

/** Google's language code as compared with the app's four ("en-US" is "en"; "hi-Latn", Hindi in Latin letters, stays apart). */
export function detectedLocale(code: string): string {
  const base = code.toLowerCase().split("-")[0];
  return isLocale(base) && !/latn/i.test(code) ? base : code.slice(0, 20);
}

// ── Names kept in four languages ────────────────────────────────────────────

/**
 * A name typed in at least one language: the empty ones take the first typed name, which the system then translates
 * (SQL `translation_values` queues a value used for more than one language). Nobody has to translate by hand.
 */
export function fillNames(raw: Readonly<Record<string, unknown>>): Record<Locale, string> {
  const read = (locale: Locale) => (typeof raw[locale] === "string" ? (raw[locale] as string).trim().replace(/\s+/g, " ") : "");
  const typed = locales.map(read).find((name) => name !== "") ?? "";
  return Object.fromEntries(locales.map((locale) => [locale, read(locale) || typed])) as Record<Locale, string>;
}

/** The languages of a stored name that nobody typed: a copy of another language's name. The form shows them empty. */
export function automaticNames(names: Partial<Record<Locale, string>> | null | undefined): Set<Locale> {
  const automatic = new Set<Locale>();
  if (!names) return automatic;
  for (const locale of locales) {
    const same = locales.filter((other) => names[other] === names[locale]);
    if (same.length < 2) continue;
    // The typed one is the one whose language the letters prove, else the first.
    const typed = same.find((other) => guessLocale(names[other] ?? "") === other) ?? same[0];
    if (locale !== typed) automatic.add(locale);
  }
  return automatic;
}
