import { test } from "node:test";
import assert from "node:assert/strict";
import { mentionedAccounts, normalizeSms, parseBankSms, toAmount } from "./sms";

const NOW = Date.parse("2026-12-22T10:00:00+03:00");
const linked = ["1234", "5678"];

function transaction(text: string, ends: readonly string[] = linked) {
  const parsed = parseBankSms(text, ends, NOW);
  assert.equal(parsed.kind, "transaction", `expected a transaction: ${text}`);
  return parsed as Extract<ReturnType<typeof parseBankSms>, { kind: "transaction" }>;
}

test("Arabic incoming transfer: money in, the amount (not the balance), sender and reference", () => {
  const parsed = transaction("حوالة واردة: محلية\nعبر: SNB\nمبلغ: 1,500.00 SAR\nالى: 1234\nمن: شركة الخدمات\nرقم العملية: FT2612220001\nالرصيد: 9,800.00 SAR");
  assert.equal(parsed.direction, "in");
  assert.equal(parsed.amount, "1500.00");
  assert.equal(parsed.counterparty, "شركة الخدمات");
  assert.equal(parsed.reference, "FT2612220001");
});

test("Arabic card purchase: money out, merchant, card ending", () => {
  const parsed = transaction("شراء عبر نقاط البيع\nبطاقة: 5678;مدى-أبل باي\nمبلغ: SAR 245.50\nلدى: محطة الوقود\nفي: 26-12-22 14:30");
  assert.equal(parsed.direction, "out");
  assert.equal(parsed.amount, "245.50");
  assert.equal(parsed.counterparty, "محطة الوقود");
  assert.deepEqual(parsed.accounts, ["5678"]);
  assert.equal(parsed.occurredAt, null, "a 2-digit year is ambiguous: the arrival time is used");
});

test("English texts, Arabic-Indic digits and the riyal sign", () => {
  assert.equal(transaction("Incoming transfer Amount: SAR 750 to A/C **1234").direction, "in");
  const purchase = transaction("Purchase of 89.90 SAR at AUTO PARTS CO with card ending 5678. Avl bal 1,200.00 SAR");
  assert.equal(purchase.direction, "out");
  assert.equal(purchase.amount, "89.90");
  assert.equal(transaction("سحب نقدي مبلغ ٣٠٠ ر.س من الحساب ١٢٣٤").amount, "300.00");
  assert.equal(transaction("إيداع 2000 ريال في حسابك").direction, "in");
});

test("a credit card purchase is money out", () => {
  assert.equal(transaction("Credit Card purchase SAR 120.00 at TIRE SHOP card *5678").direction, "out");
});

test("a stated full date is used when recent", () => {
  const parsed = transaction("Debited SAR 50 from account *1234 on 2026-12-21 09:15");
  assert.equal(parsed.occurredAt, new Date(Date.parse("2026-12-21T09:15:00+03:00")).toISOString());
  assert.equal(transaction("Debited SAR 50 from account *1234 on 2025-01-01 09:15").occurredAt, null, "too old");
});

test("one-time codes and adverts are ignored, never stored as money", () => {
  assert.deepEqual(parseBankSms("رمز التحقق: 4821 لعملية شراء بمبلغ 300 SAR لا تشارك الرمز", linked, NOW), { kind: "ignored", reason: "otp" });
  assert.deepEqual(parseBankSms("Your OTP is 998877", linked, NOW), { kind: "ignored", reason: "otp" });
  assert.deepEqual(parseBankSms("عروض نهاية العام! زوروا فروعنا", linked, NOW), { kind: "ignored", reason: "notTransaction" });
});

test("a text about another account or card is ignored", () => {
  assert.deepEqual(parseBankSms("شراء بطاقة: 9999 مبلغ: 40 SAR لدى: مطعم", linked, NOW), { kind: "ignored", reason: "otherAccount" });
  // No ending named: accepted.
  assert.equal(parseBankSms("شراء مبلغ: 40 SAR لدى: مطعم", linked, NOW).kind, "transaction");
});

test("direction or amount uncertain: unreadable, not guessed", () => {
  assert.deepEqual(parseBankSms("تم تنفيذ عملية على حسابك 1234 بمبلغ 500 SAR", linked, NOW), { kind: "unreadable" });
  assert.deepEqual(parseBankSms("تم إيداع راتبك، شكرًا لك", linked, NOW), { kind: "unreadable" });
});

test("a refused operation moved no money: ignored", () => {
  for (const text of [
    "عملية مرفوضة: شراء\nبطاقة:5678\nمبلغ:SAR 90\nالسبب: رصيد غير كاف",
    "لم تتم عملية الشراء بمبلغ 90 ريال بطاقة 5678 لعدم كفاية الرصيد",
    "Your purchase of SAR 90 at NOON was declined. Card *5678",
  ]) assert.deepEqual(parseBankSms(text, linked, NOW), { kind: "ignored", reason: "notTransaction" }, text);
  // The advice line of a completed purchase is not a refusal.
  assert.equal(transaction("شراء\nبطاقة:5678\nمبلغ:SAR 90\nإذا لم تتم العملية من قبلك اتصل بنا").direction, "out");
});

test("a purchase given back is money in", () => {
  assert.equal(transaction("عملية شراء مستردة\nبطاقة:5678\nمبلغ:SAR 50\nلدى:NOON").direction, "in");
  assert.equal(transaction("استرداد شراء\nبطاقة:5678\nمبلغ:SAR 50").direction, "in");
  assert.equal(transaction("Purchase refund SAR 50 card *5678").direction, "in");
});

test("the new riyal sign", () => {
  assert.equal(transaction("شراء\nبطاقة:5678\nمبلغ:\u20c1 60\nلدى:X").amount, "60.00");
  assert.equal(transaction("شراء بطاقة 5678 بقيمة 1,060.50 \u20c1").amount, "1060.50");
});

test("helpers", () => {
  assert.equal(normalizeSms("\u200f مبلغ:  ١٬٢٠٠٫٥٠ \r\n SAR "), "مبلغ: 1,200.50\nSAR");
  assert.equal(toAmount("1,250.5"), "1250.50");
  assert.equal(toAmount("0"), null);
  assert.equal(toAmount("1000000000"), null);
  assert.deepEqual(mentionedAccounts("Card ****4455 · account no. 1234"), ["4455", "1234"]);
});
