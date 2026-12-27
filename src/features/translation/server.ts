import "server-only";
import { createHash } from "node:crypto";
import type { Locale } from "@/i18n/config";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { collectTexts, normalizeContent, translateWith, type ContentText, type TranslationDictionary } from "./model";
import { reportTranslationError, scheduleTranslation } from "./queue";

const hashOf = (text: string) => createHash("sha256").update(normalizeContent(text), "utf8").digest("hex");
const CHUNK = 1000;

export type Lookup = Readonly<{ dictionary: TranslationDictionary; pending: readonly string[] }>;
const NOTHING: Lookup = { dictionary: {}, pending: [] };

/**
 * The saved translations of texts the caller already has. Reads the database only, never Google: a text without a
 * translation is queued there and stays in its original meanwhile. A failure answers nothing, so the page still shows.
 */
export async function lookupTranslations(locale: Locale, texts: readonly string[]): Promise<Lookup> {
  if (texts.length === 0) return NOTHING;
  try {
    const byHash = new Map(texts.map((text) => [hashOf(text), normalizeContent(text)]));
    const hashes = [...byHash.keys()];
    const client = createSupabaseAdminClient();
    const parts = await Promise.all(Array.from({ length: Math.ceil(hashes.length / CHUNK) }, (_, index) =>
      client.rpc("translation_lookup", { p_locale: locale, p_hashes: hashes.slice(index * CHUNK, (index + 1) * CHUNK) })));
    const dictionary: Record<string, string> = {};
    const pending: string[] = [];
    for (const { data, error } of parts) {
      if (error) throw new Error(`lookup failed (${error.code})`);
      for (const row of data as { hash: string; text: string | null; pending: boolean }[]) {
        const text = byHash.get(row.hash);
        if (text === undefined) continue;
        if (row.text !== null) dictionary[text] = row.text;
        else if (row.pending) pending.push(text);
      }
    }
    if (pending.length > 0) scheduleTranslation();
    return { dictionary, pending };
  } catch (error) {
    reportTranslationError("lookup", error);
    return NOTHING;
  }
}

/** For Server Components: translates texts found anywhere in `data`. In client components use `useContentText()`. */
export async function getContentText(locale: Locale, data: unknown): Promise<ContentText> {
  const { dictionary } = await lookupTranslations(locale, collectTexts(data, locale));
  const map = new Map(Object.entries(dictionary));
  return ((text: string | null | undefined) => (text == null ? text : translateWith(map, text))) as ContentText;
}

/** The originals whose translation in the reader's language contains a search text. */
export async function originalsMatching(locale: Locale, pattern: string): Promise<string[]> {
  const { data, error } = await createSupabaseAdminClient().rpc("translation_search", { p_locale: locale, p_pattern: pattern });
  if (error) { reportTranslationError("search", new Error(error.code)); return []; }
  return (data ?? []) as string[];
}
