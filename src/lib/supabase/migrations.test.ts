import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Tests run from the app folder (`npm test`).
const folder = join(process.cwd(), "supabase", "migrations");
const LEDGER = "20261223201000_migration_ledger.sql";
const files = readdirSync(folder).filter((name) => name.endsWith(".sql")).sort();
const ledger = readFileSync(join(folder, LEDGER), "utf8");

describe("migration files are recorded in supabase_migrations.schema_migrations", () => {
  it("gives every file its own version", () => {
    const versions = files.map((name) => name.split("_", 1)[0]);
    assert.equal(new Set(versions).size, versions.length);
    for (const name of files) assert.match(name, /^\d{14}_[a-z0-9_]+\.sql$/);
  });

  it("lists every file up to the ledger in the ledger", () => {
    for (const name of files.filter((file) => file <= LEDGER)) {
      const [, version, title] = /^(\d{14})_(.+)\.sql$/.exec(name)!;
      assert.ok(ledger.includes(`('${version}', '${title}')`), `${name} is missing from ${LEDGER}`);
    }
  });

  it("has every newer file record itself", () => {
    for (const name of files.filter((file) => file > LEDGER)) {
      const [, version, title] = /^(\d{14})_(.+)\.sql$/.exec(name)!;
      const sql = readFileSync(join(folder, name), "utf8").replace(/--[^\n]*/g, "").replace(/\s+/g, " ");
      assert.ok(
        sql.includes(`INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('${version}', '${title}')`),
        `${name} must end with: INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('${version}', '${title}') ON CONFLICT DO NOTHING;`,
      );
    }
  });
});
