import type { ServiceError, ServiceState } from "@/features/vehicle-service/model";

/** Periodic service by the odometer (2026-12-29). Source of the `VehicleServiceMessages` type. */
export const vehicleService = {
  title: "الصيانة الدورية",
  description: "باقي كم كيلومتر على صيانة كل سيارة، حسب العداد. التي تحتاج صيانة أولًا.",
  loadError: "تعذّر تحميل الصيانة الدورية.",
  states: { due: "حان وقت الصيانة", soon: "اقتربت الصيانة", unset: "أدخل آخر صيانة", unread: "لا توجد قراءة عداد", ok: "لا تحتاج الآن" } satisfies Record<ServiceState, string>,
  left: "باقي {km} كم على الصيانة",
  over: "تجاوزت موعد الصيانة بـ {km} كم",
  dueNow: "حان موعد الصيانة",
  unset: "لم تُسجَّل آخر صيانة بعد",
  unread: "لم يُسجَّل عداد هذه السيارة في أي رحلة أو مهمة بعد",
  last: "آخر صيانة عند {km} كم",
  current: "العداد الآن {km} كم",
  openCard: "فتح بطاقة صيانة",
  inHand: "لها بطاقة صيانة مفتوحة",
  /** The description a card opened from here starts with. */
  cardDescription: "صيانة دورية (تغيير الزيت والفلاتر والفحص).",
  record: "تسجيل آخر صيانة",
  edit: "تعديل آخر صيانة",
  form: { title: "آخر صيانة للسيارة {plate}", description: "اكتب رقم العداد وقت آخر صيانة دورية. بعدها يُحسب الموعد القادم وحده.", km: "رقم العداد وقت آخر صيانة (كم)", save: "حفظ", saving: "جارٍ الحفظ…", cancel: "إلغاء", saved: "حُفظت آخر صيانة." },
  admin: { description: "بعد كم كيلومتر تحتاج كل سيارة صيانة دورية، ومتى يصل التنبيه إلى مسؤول الصيانة.", interval: "الصيانة كل (كم)", intervalHint: "من 500 إلى 100,000 كم.", lead: "التنبيه قبلها بـ (كم)", leadHint: "يصل تنبيه عند هذا الحد، وتنبيه عاجل عندما يحين الموعد.", saved: "حُفظت المسافات." },
  feed: { soon: "اقتربت صيانة السيارة {plate}", soonHint: "باقي {km} كم على الصيانة الدورية.", due: "السيارة {plate} تحتاج صيانة الآن", dueHint: "تجاوزت موعد الصيانة الدورية بـ {km} كم." },
  errors: {
    invalidKm: "اكتب رقم العداد بالأرقام فقط.",
    aboveCurrent: "الرقم أكبر من عداد السيارة الآن. راجعه واكتبه من جديد.",
    invalidInterval: "اكتب مسافة من 500 إلى 100,000 كم.",
    invalidLead: "مسافة التنبيه يجب أن تكون أقل من مسافة الصيانة.",
    notFound: "هذه السيارة ليست ضمن سياراتك.",
    forbidden: "لا تملك صلاحية هذا الإجراء.",
    failed: "تعذّر الحفظ. حاول مرة أخرى.",
  } satisfies Record<ServiceError, string>,
};
