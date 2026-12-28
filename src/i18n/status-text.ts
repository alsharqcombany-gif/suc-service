import type { Locale } from "./config";

/**
 * Texts of the error and loading screens. Kept apart from the dictionaries: those screens run in the browser
 * (or in the proxy) without a page to hand them messages, and must not load a whole dictionary.
 */
export type StatusText = Readonly<{ title: string; description: string; retry: string; home: string; code: string; loading: string; missingTitle: string; missingDescription: string; maintenanceTitle: string; maintenanceDescription: string }>;

export const STATUS_TEXT: Readonly<Record<Locale, StatusText>> = {
  ar: { title: "تعذر تحميل الصفحة", description: "الخدمة بطيئة أو غير متاحة مؤقتًا. انتظر لحظات ثم حاول مرة أخرى.", retry: "حاول مرة أخرى", home: "الصفحة الرئيسية", code: "رقم الخطأ", loading: "جارٍ التحميل…", missingTitle: "الصفحة غير موجودة", missingDescription: "ربما نُقلت هذه الصفحة أو لم تعد متاحة لحسابك.", maintenanceTitle: "النظام تحت الصيانة", maintenanceDescription: "النظام مقفول مؤقتًا وسيعود قريبًا. تُفتح الصفحة وحدها عند عودته." },
  en: { title: "This page could not be loaded", description: "The service is slow or temporarily unavailable. Wait a moment, then try again.", retry: "Try again", home: "Home page", code: "Error code", loading: "Loading…", missingTitle: "Page not found", missingDescription: "This page may have moved, or your account can no longer open it.", maintenanceTitle: "The system is under maintenance", maintenanceDescription: "The system is closed for a while and will be back soon. This page opens by itself when it returns." },
  hi: { title: "यह पेज लोड नहीं हो सका", description: "सेवा धीमी है या कुछ समय के लिए उपलब्ध नहीं है। थोड़ा रुककर फिर से कोशिश करें।", retry: "फिर से कोशिश करें", home: "मुख्य पेज", code: "त्रुटि कोड", loading: "लोड हो रहा है…", missingTitle: "पेज नहीं मिला", missingDescription: "हो सकता है यह पेज हटा दिया गया हो, या आपका खाता इसे अब नहीं खोल सकता।", maintenanceTitle: "सिस्टम का रखरखाव चल रहा है", maintenanceDescription: "सिस्टम कुछ समय के लिए बंद है और जल्द लौटेगा। लौटने पर यह पेज अपने आप खुल जाएगा।" },
  ur: { title: "یہ صفحہ لوڈ نہیں ہو سکا", description: "سروس سست ہے یا عارضی طور پر دستیاب نہیں۔ تھوڑا انتظار کریں، پھر دوبارہ کوشش کریں۔", retry: "دوبارہ کوشش کریں", home: "مرکزی صفحہ", code: "خرابی کا کوڈ", loading: "لوڈ ہو رہا ہے…", missingTitle: "صفحہ نہیں ملا", missingDescription: "ہو سکتا ہے یہ صفحہ منتقل ہو گیا ہو، یا آپ کا اکاؤنٹ اسے اب نہیں کھول سکتا۔", maintenanceTitle: "سسٹم کی دیکھ بھال جاری ہے", maintenanceDescription: "سسٹم کچھ دیر کے لیے بند ہے اور جلد واپس آئے گا۔ واپسی پر یہ صفحہ خود کھل جائے گا۔" },
};
