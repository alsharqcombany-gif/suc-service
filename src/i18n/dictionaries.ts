import "server-only";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

const dictionaryLoaders: Record<Locale, () => Promise<Messages>> = {
  ar: () => import("@/i18n/messages/ar").then(({ messages }) => messages),
  en: () => import("@/i18n/messages/en").then(({ messages }) => messages),
  hi: () => import("@/i18n/messages/hi").then(({ messages }) => messages),
  ur: () => import("@/i18n/messages/ur").then(({ messages }) => messages),
};

export function getMessages(locale: Locale): Promise<Messages> {
  return dictionaryLoaders[locale]();
}
