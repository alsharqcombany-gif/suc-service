import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPrintHtml, type ExportDocument, type ExportSection } from "./export";

const section = (name: string, rows: ExportSection["table"]["rows"]): ExportSection => ({
  facts: [{ label: "الفرع", value: name, icon: "branch" }, { label: "مشرف الصيانة", value: "أحمد", icon: "person" }, { label: "الشهر", value: "ديسمبر 2026", icon: "calendar" }],
  table: {
    groups: [{ label: "", span: 1 }, { label: "المالية", span: 2 }],
    columns: ["اليوم", "التكلفة", "المتبقي"],
    rows,
    footer: ["الإجمالي", 3850, 12.5],
    moneyColumns: [1, 2],
  },
});

const doc: ExportDocument = {
  title: "التفاصيل اليومية",
  generated: "تاريخ إنشاء التقرير: 10 ديسمبر 2026 – 1:43 م",
  fileBase: "suc-daily-2026-12",
  sections: [section("<b>x</b>", [["d", 3850, null]]), section("الرياض", [])],
  empty: "N/A",
};

test("print page: a page per branch with its details, text escaped, money formatted, empty cells as N/A", () => {
  const page = buildPrintHtml(doc, "en", "ltr");
  assert.equal(page.match(/<section class="page">/g)?.length, 2);
  assert.match(page, /break-after: page/);
  assert.match(page, /&lt;b&gt;x&lt;\/b&gt;/);
  assert.doesNotMatch(page, /<b>x<\/b>/);
  assert.match(page, /SAR\s?3,850/);
  assert.match(page, /<span class="na">N\/A<\/span>/);
  assert.match(page, /<dt>مشرف الصيانة<\/dt><dd>أحمد<\/dd>/);
  assert.equal(page.match(/تاريخ إنشاء التقرير/g)?.length, 2, "generation time on every page");
  assert.match(page, /dir="ltr"/);
});
