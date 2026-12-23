import type { Locale } from "./config";

/**
 * Texts of the error and loading screens. Kept apart from the dictionaries: those screens run in the browser
 * (or in the proxy) without a page to hand them messages, and must not load a whole dictionary.
 */
export type StatusText = Readonly<{ title: string; description: string; retry: string; home: string; code: string; loading: string }>;

export const STATUS_TEXT: Readonly<Record<Locale, StatusText>> = {
  ar: { title: "تعذر تحميل الصفحة", description: "الخدمة بطيئة أو غير متاحة مؤقتًا. انتظر لحظات ثم حاول مرة أخرى.", retry: "حاول مرة أخرى", home: "الصفحة الرئيسية", code: "رقم الخطأ", loading: "جارٍ التحميل…" },
  en: { title: "This page could not be loaded", description: "The service is slow or temporarily unavailable. Wait a moment, then try again.", retry: "Try again", home: "Home page", code: "Error code", loading: "Loading…" },
  hi: { title: "यह पेज लोड नहीं हो सका", description: "सेवा धीमी है या कुछ समय के लिए उपलब्ध नहीं है। थोड़ा रुककर फिर से कोशिश करें।", retry: "फिर से कोशिश करें", home: "मुख्य पेज", code: "त्रुटि कोड", loading: "लोड हो रहा है…" },
  ur: { title: "یہ صفحہ لوڈ نہیں ہو سکا", description: "سروس سست ہے یا عارضی طور پر دستیاب نہیں۔ تھوڑا انتظار کریں، پھر دوبارہ کوشش کریں۔", retry: "دوبارہ کوشش کریں", home: "مرکزی صفحہ", code: "خرابی کا کوڈ", loading: "لوڈ ہو رہا ہے…" },
};
