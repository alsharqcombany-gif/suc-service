import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { questionAnswered } from "./browser";

const saved = Object.getOwnPropertyDescriptor(globalThis, "navigator");
afterEach(() => { if (saved) Object.defineProperty(globalThis, "navigator", saved); Reflect.deleteProperty(globalThis, "window"); });

function browser(state: PermissionState | null) {
  const status = Object.assign(new EventTarget(), { state });
  Object.defineProperty(globalThis, "window", { configurable: true, value: globalThis });
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { permissions: { query: async () => { if (state === null) throw new TypeError("unsupported"); return status; } } } });
  return (next: PermissionState) => { status.state = next; status.dispatchEvent(new Event("change")); };
}
const wait = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
async function track(answer: Promise<unknown>) { let done = false; void questionAnswered("location", answer).then(() => { done = true; }); await wait(); return () => done; }

test("the next question waits while the first one is on the screen, not for the first GPS position", async () => {
  const change = browser("prompt");
  const done = await track(new Promise(() => {}));
  assert.equal(done(), false);
  change("granted");
  await wait();
  assert.equal(done(), true);
});

test("a question closed without a choice, or refused, lets the next one through", async () => {
  browser("prompt");
  assert.equal((await track(Promise.resolve("denied")))(), true);
  browser("denied");
  assert.equal((await track(Promise.reject(new Error("refused"))))(), true);
});

test("where the browser cannot tell, the answer itself decides", async () => {
  browser(null);
  let answer = () => {};
  const done = await track(new Promise<void>((resolve) => { answer = resolve; }));
  assert.equal(done(), false);
  answer();
  await wait();
  assert.equal(done(), true);
});
