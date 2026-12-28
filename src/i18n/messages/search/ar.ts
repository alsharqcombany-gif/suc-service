import type { SearchKind } from "@/features/search/model";
import type { SystemRoleKey } from "@/lib/roles";

/** Global search (user request 2026-12-23): each role is told what its own search covers. */
export const search = {
  placeholders: {
    admin: "ابحث في كل النظام: شخص، لوحة، بطاقة، رحلة…",
    followup: "ابحث عن مركبة أو بطاقة أو مشرف أو ورشة",
    applications: "ابحث عن سائق أو رحلة",
    supervisor: "ابحث في بطاقاتك ومهامك وورشك ومستودعك",
    worker: "ابحث في مهامك وأعمالك ورحلاتك",
    driver: "ابحث في مهامك ورحلاتك",
    carwash: "ابحث في أعمالك أو عن زميل",
    developer: "ابحث عن حساب أو تذكرة دعم",
  } satisfies Record<SystemRoleKey, string>,
  kinds: {
    page: "الصفحات",
    person: "الأشخاص",
    branch: "الفروع",
    vehicle: "المركبات",
    card: "بطاقات الصيانة",
    workshop: "مراكز الصيانة",
    trip: "الرحلات",
    task: "المهام المسندة",
    work: "أعمالي",
    vault: "معاملات الخزنة",
    wallet: "الحساب البنكي",
    part: "قطع الغيار",
    ticket: "تذاكر الدعم",
  } satisfies Record<SearchKind | "page", string>,
  clear: "مسح البحث",
  results: "نتائج البحث",
  loading: "جارٍ البحث…",
  empty: "لا توجد نتائج لـ «{query}»",
  error: "تعذر البحث. حاول مرة أخرى.",
  partial: "تعذر البحث في: {kinds}",
  more: "توجد نتائج أخرى، اكتب المزيد لتضييقها",
  untitled: "بدون وصف",
  trips: { filtered: "نتائج «{query}»", showAll: "عرض كل الرحلات", none: "لا توجد رحلات مطابقة" },
};
