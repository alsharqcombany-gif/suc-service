import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const files = readdirSync("src", { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".tsx")).map((file) => path.posix.join("src", file.split(path.sep).join("/")));

/**
 * Without a connection a server action's call itself fails. Inside `startTransition` an unhandled failure replaces the
 * whole page with the error screen: ending a trip or saving an evaluation offline lost the page (QA 2026-12-24).
 */
/** They answer a failure themselves. */
const ANSWERS_ITSELF = ["postForm(", "sendAttachment("];
const RESULT = /const result = await ([^]*?);\n/g;

function unhandled(source: string): string[] {
  return source.split(/\bstart\w*\(async \(\) => \{/).slice(1).flatMap((rest) => {
    const block = rest.slice(0, 1500);
    return [...block.slice(0, block.search(/\n {2,4}\}\);/) >>> 0).matchAll(RESULT)].map(([, call]) => call).filter((call) => !call.includes(".catch(") && !ANSWERS_ITSELF.some((name) => call.startsWith(name)) && !/^\s*try \{/.test(rest));
  });
}

test("the pattern is recognised", () => {
  assert.equal(unhandled("startTransition(async () => {\n      const result = await save(1);\n      done();\n    });").length, 1);
  assert.equal(unhandled("startTransition(async () => {\n      const result = await save(1).catch(() => failed);\n      done();\n    });").length, 0);
});

test("a lost connection never replaces the page", () => {
  assert.ok(files.length > 100);
  assert.deepEqual(files.flatMap((file) => unhandled(readFileSync(file, "utf8")).map((call) => `${file}: ${call.slice(0, 80)}`)), []);
});

/** The same for the forms React sends itself: "add a branch" offline lost the page and what was typed (2026-12-27). */
test("a form sent without a connection stays as it was filled in", () => {
  const found = files.flatMap((file) => [...readFileSync(file, "utf8").matchAll(/ useActionState\(([^,)]{0,60})/g)].map(([, action]) => action).filter((action) => !action.startsWith("keepForm(")).map((action) => `${file}: ${action}`));
  assert.deepEqual(found, []);
});

/** The server and the phone write the same time only in a named zone; without one the page was drawn twice (QA 2026-12-24). */
test("every date is written in a named time zone", () => {
  const device = new Set(["src/components/supervisor/gps-diagnostics-panel.tsx"]);
  // Up to the end of its statement: the options may hold brackets of their own.
  const found = files.filter((file) => !device.has(file)).flatMap((file) => readFileSync(file, "utf8").split("new Intl.DateTimeFormat(").slice(1)
    .map((rest) => rest.slice(0, 300).split(";")[0]).filter((rest) => !rest.includes("timeZone")).map((rest) => `${file}: ${rest.slice(0, 90)}`));
  assert.deepEqual(found, []);
});

/** A refresh nobody asked for must wait for the form being filled in (user report 2026-12-26): `refreshPage` does. */
test("live and timed updates never refresh the page directly", () => {
  const found = files.filter((file) => {
    const source = readFileSync(file, "utf8");
    return /use(?:LiveUpdates|SafeRefresh)\([^;]*=> router\.refresh\(\)/.test(source.replace(/refreshPage\(\(\) => router\.refresh\(\)/g, ""))
      || /set(?:Timeout|Interval)\(\(\) => router\.refresh\(\)/.test(source);
  });
  assert.deepEqual(found, []);
});
