/**
 * Reading a bank's text message (user request 2026-12-22): the Maintenance Supervisor's phone forwards
 * every text from their bank, or they paste one. This decides whether it is money in or out of the
 * linked account, and how much. Saudi banks write in Arabic or English with varied layouts, so the
 * rules are keyword-based and conservative: when the direction or the amount is not certain the text is
 * "unreadable" (shown to the supervisor), never guessed. One-time codes, refused
 * operations and other accounts are ignored.
 */

export type SmsDirection = "in" | "out";

export type ParsedSms =
  | Readonly<{
      kind: "transaction";
      direction: SmsDirection;
      /** Fixed two decimals, e.g. "1250.00". */
      amount: string;
      reference: string | null;
      counterparty: string | null;
      /** When the text states a full date (4-digit year); null: use the time it arrived. */
      occurredAt: string | null;
      /** Account or card endings the text names. */
      accounts: readonly string[];
    }>
  | Readonly<{ kind: "ignored"; reason: "otp" | "otherAccount" | "notTransaction" }>
  | Readonly<{ kind: "unreadable" }>;

export const SMS_MAX_LENGTH = 2000;
const AMOUNT_MAX_MINOR = BigInt(100_000_000) * BigInt(100);

/** Arabic-Indic digits to ASCII, direction marks removed, separators unified, spaces collapsed. */
export function normalizeSms(text: string): string {
  return text
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\u061c\ufeff]/g, "")
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/٫/g, ".")
    .replace(/٬/g, ",")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ *\n */g, "\n")
    .trim()
    .slice(0, SMS_MAX_LENGTH);
}

const OTP = /(\bOTP\b|رمز التحقق|رمز التفعيل|رمز الدخول|رمز التأكيد|كلمة المرور|كلمة السر|verification code|one[- ]time|passcode|activation code|لا تشارك|do not share)/i;

// The bank refused it: no money moved. Not the advice line "if the operation was not completed by you, call…".
const DECLINED = /(مرفوض|تم رفض|رفضت|(?<!(?:إذا|اذا|إن|حال) )لم تتم |لم تنجح|فشلت |فشل عملية|غير ناجحة|\bdeclined\b|\brejected\b|\bunsuccessful\b|\b(?:has|was|is) failed\b|\bfailed (?:purchase|transaction|payment|transfer)\b|\b(?:purchase|transaction|payment|transfer) failed\b)/i;
// A purchase given back names the purchase first, but the money comes in.
const REFUND = /(شراء (?:[^\n]{0,15} )?(?:مسترد|مسترجع)|(?:عكس|إلغاء|الغاء) (?:عملية )?(?:ال)?شراء|\bpurchase (?:refund|reversal)\b|\breversed purchase\b)/i;

// Phrases that contain a misleading keyword ("credit card purchase" is money out).
const NEUTRAL = /(credit card|بطاقة ائتمان(ية)?|البطاقة الائتمانية|بطاقة الائتمان|available credit|الحد الائتماني)/gi;
const MONEY_IN = /(حوالة واردة|حواله وارده|تحويل وارد|واردة|وارد|إيداع|ايداع|أودع|اودع|استلام|مستلمة|استرداد|استرجاع|إضافة|اضافة|أضيف|اضيف|راتب|\bcredited\b|\bcredit\b|\bdeposit(ed)?\b|\bincoming\b|\breceived\b|\brefund(ed)?\b|\btransfer from\b)/i;
const MONEY_OUT = /(حوالة صادرة|حواله صادره|تحويل صادر|صادرة|صادر|شراء|مشتريات|سحب|خصم|مدين|دفع|سداد|مدفوعات|تحويل إلى|تحويل الى|\bpurchase[sd]?\b|\bwithdraw(al|n)?\b|\bdebited\b|\bdebit\b|\bpayment\b|\bpaid\b|\boutgoing\b|\btransfer to\b|\bPOS\b|\bATM\b|\bspent\b)/i;

const NUMBER = String.raw`(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)`;
const CURRENCY = String.raw`(?:SAR|SR|ر\.?\s?س\.?|ريال(?: سعودي)?|\u20c1|\ufdfc)`;
const LABELLED_AMOUNT = new RegExp(String.raw`(?:المبلغ|مبلغ|بمبلغ|amount|amt)\s*[:：]?\s*(?:${CURRENCY}\s*)?${NUMBER}`, "gi");
const CURRENCY_AMOUNT = new RegExp(String.raw`${CURRENCY}\s*${NUMBER}|${NUMBER}\s*${CURRENCY}`, "gi");
// A figure right after one of these is a balance or a limit, not the amount moved.
const NOT_AMOUNT_BEFORE = /(رصيد|الرصيد|المتاح|متاح|balance|bal\b|available|avl|limit|الحد|fee|رسوم)[^\n]{0,20}$/i;

/** "1,250.5" → "1250.50"; null when not a positive amount up to 100,000,000. */
export function toAmount(raw: string): string | null {
  const plain = raw.replace(/,/g, "");
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(plain);
  if (!match) return null;
  const whole = match[1].replace(/^0+(?=\d)/, "");
  const cents = (match[2] ?? "").padEnd(2, "0");
  const minor = BigInt(whole) * BigInt(100) + BigInt(cents);
  if (minor <= BigInt(0) || minor > AMOUNT_MAX_MINOR) return null;
  return `${whole}.${cents}`;
}

function findAmount(text: string): string | null {
  for (const pattern of [LABELLED_AMOUNT, CURRENCY_AMOUNT]) {
    for (const match of text.matchAll(pattern)) {
      const before = text.slice(Math.max(0, (match.index ?? 0) - 30), match.index ?? 0);
      if (pattern === CURRENCY_AMOUNT && NOT_AMOUNT_BEFORE.test(before)) continue;
      const raw = match.slice(1).find((group) => group !== undefined);
      const amount = raw ? toAmount(raw) : null;
      if (amount) return amount;
    }
  }
  return null;
}

function findDirection(text: string): SmsDirection | null {
  if (REFUND.test(text)) return "in";
  const plain = text.replace(NEUTRAL, " ");
  const incoming = MONEY_IN.exec(plain);
  const outgoing = MONEY_OUT.exec(plain);
  if (incoming && outgoing) return incoming.index <= outgoing.index ? "in" : "out";
  return incoming ? "in" : outgoing ? "out" : null;
}

const ACCOUNT_PATTERNS = [
  /(?:بطاقة|البطاقة|بطاقه|حساب|الحساب|card|account|acc|a\/c)[^\d\n]{0,25}?[*xX•.]*(\d{4})\b/gi,
  /(?:الى|إلى|من|to|from)\s*[:：]\s*[*xX•.]+(\d{4})\b/gi,
  /(?:الى|إلى|من|to|from)\s*[:：]\s*(\d{4})\s*(?:$|\n|;)/gim,
];

/** Account or card endings the text names (4 digits after a label or a mask). */
export function mentionedAccounts(text: string): string[] {
  const found = new Set<string>();
  for (const pattern of ACCOUNT_PATTERNS) for (const match of text.matchAll(pattern)) found.add(match[1]);
  return [...found];
}

const REFERENCE = /(?:رقم العملية|الرقم المرجعي|رقم المرجع|المرجع|مرجع|رقم الحوالة|ref(?:erence)?(?:\s*no\.?)?|trx(?:\s*id)?|transaction\s*(?:id|no\.?))\s*[:：#]?\s*([A-Za-z0-9][A-Za-z0-9-]{3,39})/i;

function findCounterparty(text: string, direction: SmsDirection): string | null {
  const labels = direction === "in" ? "(?:من|المرسل|from|sender)" : "(?:لدى|لدي|عند|المستفيد|إلى|الى|at|to|merchant)";
  const match = new RegExp(String.raw`(?:^|\n|;|\s)${labels}\s*[:：]\s*([^\n;]{2,60})`, "i").exec(text);
  const value = match?.[1].trim() ?? null;
  // A masked number is the account, not a name.
  return value && !/^[*xX•.\d\s]+$/.test(value) ? value : null;
}

/** A stated date with a 4-digit year (yyyy-mm-dd or dd/mm/yyyy) and an optional time, as Riyadh time. */
function findDate(text: string, now: number): string | null {
  const ymd = /\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T,]+(\d{1,2}):(\d{2}))?/.exec(text);
  const dmy = /\b(\d{1,2})[-/.](\d{1,2})[-/.](20\d{2})(?:[ T,]+(\d{1,2}):(\d{2}))?/.exec(text);
  const parts = ymd ? [ymd[1], ymd[2], ymd[3], ymd[4], ymd[5]] : dmy ? [dmy[3], dmy[2], dmy[1], dmy[4], dmy[5]] : null;
  if (!parts) return null;
  const [year, month, day, hour = "12", minute = "00"] = parts;
  const m = Number(month), d = Number(day), h = Number(hour), min = Number(minute);
  if (m < 1 || m > 12 || d < 1 || d > 31 || h > 23 || min > 59) return null;
  const at = Date.parse(`${year}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}T${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}:00+03:00`);
  // Only a recent date is believed (a forwarded text arrives within minutes; a pasted one may be older).
  if (!Number.isFinite(at) || at > now + 10 * 60_000 || at < now - 60 * 86_400_000) return null;
  return new Date(at).toISOString();
}

/**
 * Reads one bank text. `linked`: the endings of the linked account and card; a text naming only other
 * endings is ignored. `now` bounds a stated date.
 */
export function parseBankSms(input: string, linked: readonly string[], now: number = Date.now()): ParsedSms {
  const text = normalizeSms(input);
  if (text.length < 8) return { kind: "unreadable" };
  if (OTP.test(text)) return { kind: "ignored", reason: "otp" };
  if (DECLINED.test(text)) return { kind: "ignored", reason: "notTransaction" };
  const direction = findDirection(text);
  const amount = findAmount(text);
  if (!direction && !amount) return { kind: "ignored", reason: "notTransaction" };
  if (!direction || !amount) return { kind: "unreadable" };
  const accounts = mentionedAccounts(text);
  if (accounts.length > 0 && linked.length > 0 && !accounts.some((ending) => linked.includes(ending))) return { kind: "ignored", reason: "otherAccount" };
  return {
    kind: "transaction",
    direction,
    amount,
    reference: REFERENCE.exec(text)?.[1] ?? null,
    counterparty: findCounterparty(text, direction),
    occurredAt: findDate(text, now),
    accounts,
  };
}
