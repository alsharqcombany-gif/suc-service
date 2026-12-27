import "server-only";
import type { Locale } from "@/i18n/config";
import { classifyFailure, detectedLocale, type Failure } from "./model";

/**
 * Google Cloud Translation, Basic (v2), called only from the server. The key (GOOGLE_TRANSLATE_API_KEY) goes in a
 * header, never in an address, a log or the browser. Without a key nothing is sent and every text stays as typed.
 */
const GOOGLE_ENDPOINT = "https://translation.googleapis.com/language/translate/v2";
const TIMEOUT_MS = 15_000;

export function translationConfigured(): boolean {
  return Boolean(process.env.GOOGLE_TRANSLATE_API_KEY?.trim());
}

/** Tests answer in Google's place, on this machine only: any other address is ignored, so texts cannot be sent elsewhere. */
function endpoint(): string {
  const local = process.env.GOOGLE_TRANSLATE_TEST_ENDPOINT;
  return local && /^http:\/\/(127\.0\.0\.1|localhost):\d+\//.test(local) ? local : GOOGLE_ENDPOINT;
}

export type GoogleAnswer =
  | Readonly<{ ok: true; items: readonly Readonly<{ text: string; detected: string | null }>[] }>
  | Readonly<{ ok: false; failure: Failure }>;

/** Translates one group of texts. `source` null: Google names each text's language (no extra charge). */
export async function translateTexts(texts: readonly string[], target: Locale, source: string | null, timeoutMs = TIMEOUT_MS): Promise<GoogleAnswer> {
  let response: Response;
  try {
    response = await fetch(endpoint(), {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8", "x-goog-api-key": process.env.GOOGLE_TRANSLATE_API_KEY!.trim() },
      body: JSON.stringify({ q: texts, target, format: "text", ...(source ? { source } : {}) }),
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
      redirect: "error",
    });
  } catch {
    return { ok: false, failure: classifyFailure(0, "") };
  }
  if (!response.ok) return { ok: false, failure: classifyFailure(response.status, (await response.text().catch(() => "")).slice(0, 2000)) };
  const body = (await response.json().catch(() => null)) as { data?: { translations?: { translatedText?: unknown; detectedSourceLanguage?: unknown }[] } } | null;
  const answers = body?.data?.translations;
  if (!Array.isArray(answers) || answers.length !== texts.length) return { ok: false, failure: { code: "bad_answer", permanent: false, pauseSeconds: 0 } };
  return {
    ok: true,
    items: answers.map((answer) => ({
      text: typeof answer.translatedText === "string" ? answer.translatedText : "",
      detected: source === null && typeof answer.detectedSourceLanguage === "string" ? detectedLocale(answer.detectedSourceLanguage) : null,
    })),
  };
}

/** An answer is kept this long, so an open Developer page does not ask Google every minute; "Check now" always asks. */
const CONNECTED_MS = 10 * 60_000;
const NOT_CONNECTED_MS = 20_000;
let checked: { until: number; answer: Promise<boolean> } | null = null;

/**
 * Whether Google translates for us, for the Developer page. It really translates one letter: a key can be in place and
 * be refused, or its billing be closed. A used-up quota or a rate limit still means connected. A refusal is not
 * charged; the letter is, at most 144 a day by itself, which the monthly limit leaves room for.
 */
export function translationConnected(fresh = false): Promise<boolean> {
  if (!translationConfigured()) return Promise.resolve(false);
  if (!fresh && checked && Date.now() < checked.until) return checked.answer;
  const answer = translateTexts(["a"], "ar", "en", 4_000)
    .then((result) => result.ok || result.failure.code === "quota_exceeded" || result.failure.code === "rate_limited", () => false);
  const entry = { until: Date.now() + NOT_CONNECTED_MS, answer };
  checked = entry;
  void answer.then((connected) => { if (connected) entry.until = Date.now() + CONNECTED_MS; });
  return answer;
}
