import { test } from "node:test";
import assert from "node:assert/strict";
import type { ExportDocument, ExportSection } from "./export";
import { buildWorkbook } from "./xlsx";

const section = (name: string, rows: ExportSection["table"]["rows"] = []): ExportSection => ({
  facts: [{ label: "الفرع", value: name }],
  table: { groups: [{ label: "", span: 1 }, { label: "المالية", span: 2 }], columns: ["اليوم", "التكلفة", "المتبقي"], rows, footer: ["الإجمالي", 3850, 12.5], moneyColumns: [1] },
});
const doc = (sections: readonly ExportSection[]): ExportDocument => ({ title: "التفاصيل اليومية", generated: "الآن", fileBase: "suc-daily-2026-12", sections, empty: "N/A" });

/** Reads the stored files back through the zip's own directory. */
function unzip(bytes: Uint8Array): Record<string, string> {
  const view = new DataView(bytes.buffer);
  const text = (from: number, length: number) => new TextDecoder().decode(bytes.subarray(from, from + length));
  const end = bytes.length - 22;
  assert.equal(view.getUint32(end, true), 0x06054b50);
  const files: Record<string, string> = {};
  let at = view.getUint32(end + 16, true);
  for (let left = view.getUint16(end + 10, true); left > 0; left -= 1) {
    assert.equal(view.getUint32(at, true), 0x02014b50);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const offset = view.getUint32(at + 42, true);
    assert.equal(view.getUint32(offset, true), 0x04034b50);
    files[text(at + 46, nameLength)] = text(offset + 30 + nameLength, size);
    at += 46 + nameLength;
  }
  assert.equal(at, end);
  return files;
}

test("workbook: a right-to-left sheet per branch, real numbers and dates, text never a formula", () => {
  const files = unzip(buildWorkbook(doc([section("سكاكا", [["2026-12-01", 3850, null], ["=1+1 <b>", 7, 2.5]]), section("الرياض")]), "rtl"));
  assert.match(files["xl/workbook.xml"], /name="سكاكا".*name="الرياض"/);
  const sheet = files["xl/worksheets/sheet1.xml"];
  assert.ok(files["xl/worksheets/sheet2.xml"]);
  assert.match(sheet, /rightToLeft="1"/);
  assert.match(sheet, /<c r="A7" s="9"><v>46357<\/v><\/c><c r="B7" s="8"><v>3850<\/v><\/c>/);
  assert.match(sheet, /<c r="C7"[^>]*t="inlineStr"><is><t[^>]*>N\/A</);
  assert.match(sheet, /<c r="A8"[^>]*t="inlineStr"><is><t[^>]*>=1\+1 &lt;b&gt;</);
  assert.doesNotMatch(sheet, /<f>/);
  assert.match(sheet, /<mergeCell ref="B5:C5"\/>/);
  assert.match(sheet, /<c r="B9" s="14"><v>3850<\/v>/);
});

test("workbook: sheet names are valid and unique, and an empty report still has a sheet", () => {
  const long = "x".repeat(40);
  const names = (sections: readonly ExportSection[]) => [...unzip(buildWorkbook(doc(sections), "ltr"))["xl/workbook.xml"].matchAll(/<sheet name="([^"]*)"/g)].map((match) => match[1]);
  assert.deepEqual(names([section("A/B"), section("a b"), section(long), section(long), section("")]), ["A B", "a b (2)", "x".repeat(31), `${"x".repeat(27)} (2)`, "Sheet 5"]);
  assert.equal(names([]).length, 1);
});
