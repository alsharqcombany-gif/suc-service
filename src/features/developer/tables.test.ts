import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { locales } from "../../i18n/config";
import type { TablesMessages } from "../../i18n/messages/tables";
import { accountIds, groupTables, isTableName, pageFrom, recordHref, referenceHref, TABLE_GROUP_KEYS, TABLE_GROUPS, type TableColumn, type TablePage } from "./tables";

// eslint-disable-next-line @typescript-eslint/no-require-imports -- the words of every language, without a loader each
const wordsOf = (locale: string) => require(`../../i18n/messages/tables/${locale}`).tables as TablesMessages;
const column = (name: string, more: Partial<TableColumn> = {}): TableColumn => ({ name, type: "text", key: false, required: false, hidden: null, references: null, ...more });

describe("the Developer's data tables", () => {
  const known = TABLE_GROUP_KEYS.flatMap((group) => [...TABLE_GROUPS[group]] as string[]);

  it("puts every table of the migrations in one group, named in every language", () => {
    const folder = join(process.cwd(), "supabase", "migrations");
    const exists = new Set<string>();
    for (const file of readdirSync(folder).filter((name) => name.endsWith(".sql")).sort()) {
      const sql = readFileSync(join(folder, file), "utf8").replace(/--[^\n]*/g, "");
      for (const [, verb, names] of sql.matchAll(/\b(CREATE TABLE(?: IF NOT EXISTS)?|DROP TABLE(?: IF EXISTS)?)\s+((?:public\.\w+(?:\s*,\s*)?)+)/gi)) {
        for (const [, name] of names.matchAll(/public\.(\w+)/g)) if (/^create/i.test(verb)) exists.add(name); else exists.delete(name);
      }
    }
    assert.equal(new Set(known).size, known.length, "a table is in two groups");
    assert.deepEqual([...exists].filter((name) => !known.includes(name)), [], "add these to TABLE_GROUPS and i18n/messages/tables");
  });

  it("has the same words in every language", () => {
    const shared = Object.keys(wordsOf("en").columns).sort();
    for (const locale of locales) {
      const words = wordsOf(locale);
      assert.deepEqual(Object.keys(words.columns).sort(), shared, locale);
      for (const name of known) assert.ok((words.tables as Record<string, string>)[name], `${locale}: ${name}`);
    }
  });

  it("still shows a table nobody has grouped", () => {
    const groups = groupTables([{ name: "brand_new", rows: 1, exact: true, bytes: 1 }, { name: "trips", rows: 1, exact: true, bytes: 1 }]);
    assert.deepEqual(groups.map(({ group, tables }) => [group, tables.map(({ name }) => name)]), [["trips", ["trips"]], ["other", ["brand_new"]]]);
  });

  it("opens a record by its whole key, and never puts a hidden key in an address", () => {
    const pair = [column("bucket", { key: true }), column("path", { key: true }), column("kind")];
    assert.equal(recordHref("purged_images", pair, { values: ["a b", "x/y?z", "k"], labels: [] }), "/tables/purged_images/record?bucket=a+b&path=x%2Fy%3Fz");
    assert.equal(recordHref("registration_handoffs", [column("token_hash", { key: true, hidden: "secret" })], { values: [""], labels: [] }), null);
    assert.equal(recordHref("no_key", [column("a")], { values: ["1"], labels: [] }), null);
  });

  it("links a value to the record it points to, and names accounts instead", () => {
    const branch = column("branch_id", { type: "uuid", references: { schema: "public", table: "branches", column: "id" } });
    const person = column("user_id", { type: "uuid", references: { schema: "auth", table: "users", column: "id" } });
    assert.equal(referenceHref(branch, "b1"), "/tables/branches/record?id=b1");
    assert.equal(referenceHref(branch, null), null);
    assert.equal(referenceHref(person, "u1"), null);
    const page: TablePage = { table: "t", columns: [branch, person], sort: null, total: 3, exact: true, rows: [["b1", "u1"], ["b2", "u1"], ["b3", null]].map((values) => ({ values, labels: [null, null] })) };
    assert.deepEqual(accountIds(page), ["u1"]);
  });

  it("accepts only plain names and page numbers from the address", () => {
    for (const bad of ["", "Vehicles", "a;drop", "pg.x", "a b", "../x"]) assert.equal(isTableName(bad), false, bad);
    assert.equal(isTableName("worker_work_reports"), true);
    assert.deepEqual(["3", "0", "-1", "x", undefined].map(pageFrom), [3, 1, 1, 1, 1]);
  });
});
