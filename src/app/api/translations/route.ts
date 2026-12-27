import { NextResponse } from "next/server";
import { authorizeRequest } from "@/features/auth/session";
import { LOOKUP_MAX, TEXT_MAX } from "@/features/translation/model";
import { lookupTranslations } from "@/features/translation/server";
import { isLocale } from "@/i18n/config";

/**
 * Saved translations of texts already on the reader's screen (lists that updated themselves, chats, dialogs). It never
 * translates on request: a text the system does not know is answered with nothing and is not sent anywhere.
 */
export async function POST(request: Request) {
  const auth = await authorizeRequest(undefined, { readOnly: true, duringTask: true });
  if (!auth.ok) return auth.response;
  const body = (await request.json().catch(() => null)) as { locale?: unknown; texts?: unknown } | null;
  const { locale, texts } = body ?? {};
  if (typeof locale !== "string" || !isLocale(locale) || !Array.isArray(texts) || texts.length > LOOKUP_MAX || !texts.every((text) => typeof text === "string" && text.length <= TEXT_MAX * 2)) {
    return NextResponse.json({ error: "invalid" }, { status: 400 });
  }
  return NextResponse.json(await lookupTranslations(locale, texts as string[]), { headers: { "Cache-Control": "private, no-store" } });
}
