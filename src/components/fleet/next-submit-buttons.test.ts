import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

/**
 * A form's "Next" button and its "Save" button in the same place need distinct keys. Without them React turns the
 * one into the other during the click, and the browser then submits the form: "Next" saves, skipping the last tab
 * (found in maintenance cards, then in evaluations and task assignment, 2026-12-24).
 */
const SWITCH = /\?\s*\(?\s*<button\b([^]{0,900}?)<\/button>\s*\)?\s*:\s*\(?\s*<button\b([^]{0,500}?)>/g;
/** Its state changes after the click, in the recorder's own event, never during it. */
const CHANGES_LATER = new Set(["src/components/admin/communications-workspace.tsx"]);

const submits = (button: string) => button.includes('type="submit"') || !button.includes("type=");

function unkeyed(source: string): string[] {
  return [...source.matchAll(SWITCH)].filter(([, first, second]) => submits(first) !== submits(second) && !(first.includes("key=") && second.includes("key="))).map(([text]) => text.slice(0, 80));
}

test("the pattern is recognised", () => {
  assert.equal(unkeyed('{a ? (<button type="button">x</button>) : (<button type="submit">y</button>)}').length, 1);
  assert.equal(unkeyed('{a ? (<button key="n" type="button">x</button>) : (<button key="s" type="submit">y</button>)}').length, 0);
});

test("no Next button can turn into a submit button during its click", () => {
  const files = readdirSync("src", { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".tsx")).map((file) => path.posix.join("src", file.split(path.sep).join("/")));
  assert.ok(files.length > 100);
  const found = files.filter((file) => !CHANGES_LATER.has(file)).flatMap((file) => unkeyed(readFileSync(file, "utf8")).map((text) => `${file}: ${text}`));
  assert.deepEqual(found, []);
});
