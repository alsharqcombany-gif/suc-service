import assert from "node:assert/strict";
import Module from "node:module";
import path from "node:path";
import { test } from "node:test";
import { locales, SUPERVISOR_PAGE_KEYS, type Locale } from "../../i18n/config";
import { fieldNavigation } from "../field/dashboard";
import { isTourStepId, labelAt, nextTourState, opensNextPage, partSteps, readTourState, resumeStep, tourIsDue, tourSentences, tourTextParts } from "./model";
import { TOUR_FORMS, TOUR_ROLES, isTourRole, tourSteps, type TourRole } from "./steps";

/* The dictionaries import each other through "@/", which only the application's bundler resolves. */
const root = path.join(__dirname, "../..");
const modules = Module as unknown as { _resolveFilename: (request: string, ...rest: unknown[]) => string };
const resolve = modules._resolveFilename;
modules._resolveFilename = function (request, ...rest) {
  return resolve.call(this, request.startsWith("@/") ? path.join(root, request.slice(2)) : request, ...rest);
};
type Texts = Readonly<{ greeting: string; steps: Readonly<Record<string, readonly string[]>> }> & Readonly<Record<string, unknown>>;
/* eslint-disable @typescript-eslint/no-require-imports -- loaded after the resolver above is in place */
const wordsOf = (locale: Locale) => require(`../../i18n/messages/tour/${locale}`).tour as Texts;
const messagesOf = (locale: Locale) => require(`../../i18n/messages/${locale}`).messages as unknown;
/* eslint-enable @typescript-eslint/no-require-imports */

const pagesOf = (role: TourRole): readonly string[] => (role === "supervisor" ? ["dashboard", ...SUPERVISOR_PAGE_KEYS] : fieldNavigation(role, role)).map((page) => (page === "dashboard" ? "/" : `/${page}`));

test("the tour is for the Worker, the Driver and the Maintenance Supervisor only", () => {
  assert.deepEqual([...TOUR_ROLES], ["worker", "driver", "supervisor"]);
  for (const role of ["admin", "followup", "carwash", "applications", "developer", null, undefined]) assert.equal(isTourRole(role), false);
});

test("a role is shown its own pages, all of them, and no others", () => {
  for (const role of TOUR_ROLES) {
    const shown = new Set(partSteps(role, "app", true).map((step) => step.page));
    shown.delete("/account/profile");
    assert.deepEqual([...shown].sort(), [...pagesOf(role)].sort(), role);
    for (const step of tourSteps(role)) {
      const link = /a\[href="([^"]+)"\]/.exec(step.target ?? "")?.[1];
      if (link) assert.ok(pagesOf(role).includes(link), `${role} ${step.id}: ${link}`);
    }
  }
});

test("steps are unique, and one that needs something open says how it is opened", () => {
  for (const role of TOUR_ROLES) {
    const ids = tourSteps(role).map((step) => step.id);
    assert.equal(new Set(ids).size, ids.length, role);
    for (const { open } of tourSteps(role)) if (open && open !== "menu" && open !== "account") assert.ok(TOUR_FORMS[open].button);
  }
});

test("every step has its words in every language, and the labels they name exist", () => {
  const ids = new Set([...TOUR_ROLES.flatMap((role) => tourSteps(role).map((step) => step.id as string)), "phoneFixed", "refused", "blocked"]);
  const english = wordsOf("en");
  for (const locale of locales) {
    const words = wordsOf(locale);
    const messages = messagesOf(locale);
    assert.deepEqual(Object.keys(words.steps).sort(), [...ids].sort(), locale);
    assert.ok(words.greeting.includes("{name}"), locale);
    for (const [id, lines] of Object.entries(words.steps)) {
      assert.equal(lines.length, english.steps[id].length, `${locale} ${id}`);
      for (const line of lines) {
        assert.ok(line.trim(), `${locale} ${id}`);
        for (const [, label] of line.matchAll(/\{([^}]+)\}/g)) {
          const text = labelAt(messages, label);
          assert.ok(text, `${locale} ${id}: ${label}`);
          assert.ok(!text.includes("{"), `${locale} ${id}: ${label} has a value of its own`);
        }
      }
    }
    // The supervisor's menu says the same words for the pages every role has.
    for (const page of ["communications", "support"]) assert.equal(labelAt(messages, `navigation.supervisorPages.${page}`), labelAt(messages, `navigation.fieldPages.${page}`), `${locale} ${page}`);
  }
});

test("a step that lights the link to the next page goes on when the link is pressed, and asks for one press", () => {
  for (const role of TOUR_ROLES) {
    for (const drawer of [true, false]) {
      const steps = partSteps(role, "app", drawer);
      const doors = steps.filter((step, index) => opensNextPage(step, steps[index + 1])).map((step) => step.id as string);
      assert.deepEqual(doors, steps.map((step) => step.id as string).filter((id) => /^go[A-Z]/.test(id) || id === "accountProfile"), role);
      for (const locale of locales) for (const id of doors) assert.equal(wordsOf(locale).steps[id].length, 3, `${locale} ${id}`);
    }
  }
});

test("labels stand apart from the words around them", () => {
  assert.deepEqual(tourTextParts("Press {a.b-c}.", { a: { "b-c": "Start" } }), [{ text: "Press ", label: false }, { text: "Start", label: true }, { text: ".", label: false }]);
});

test("the tour opens by itself for first-time accounts, until it is finished", () => {
  assert.equal(tourIsDue(null, false), true);
  assert.equal(tourIsDue(null, true), false, "an account from before the tour");
  assert.equal(tourIsDue({ status: "active", step: "menu" }, true), true);
  assert.equal(tourIsDue({ status: "done", step: null }, true), false);
  assert.equal(tourIsDue({ status: "done", step: null }, false), false);
});

test("the saved state is read strictly", () => {
  assert.deepEqual(readTourState({ tour: { status: "active", step: "menu" } }), { status: "active", step: "menu" });
  assert.deepEqual(readTourState({ tour: { status: "done" } }), { status: "done", step: null });
  for (const value of [null, {}, { tour: null }, { tour: "done" }, { tour: { status: "other" } }]) assert.equal(readTourState(value), null);
});

test("a refresh opens the furthest known step of that part", () => {
  const steps = partSteps("worker", "app", false);
  assert.equal(resumeStep(steps).id, "welcome");
  assert.equal(resumeStep(steps, "menu", "taskType").id, "taskType");
  assert.equal(resumeStep(steps, "taskType", "menu").id, "taskType");
  assert.equal(resumeStep(steps, "finish", "removed", null).id, "welcome");
  assert.equal(steps.some((step) => step.id === "menuButton"), false);
  assert.equal(partSteps("worker", "app", true).some((step) => step.id === "menuButton"), true);
});

test("only an open tour moves, and the end is final", () => {
  const active = { status: "active", step: "menu" } as const;
  assert.deepEqual(nextTourState(active, { step: "inbox", done: false }), { status: "active", step: "inbox" });
  assert.equal(nextTourState(active, { step: "menu", done: false }), null);
  assert.deepEqual(nextTourState(active, { step: "done", done: true }), { status: "done", step: null });
  assert.equal(nextTourState({ status: "done", step: null }, { step: "menu", done: false }), null);
  assert.equal(nextTourState(null, { step: "menu", done: true }), null, "never opened for this account");
  assert.equal(isTourStepId("driver", "taskType"), false);
  assert.equal(isTourStepId("driver", "tripPlate"), true);
  assert.equal(isTourStepId("worker", 4), false);
});

test("each sentence is a line of its own, and labels are never cut", () => {
  assert.deepEqual(tourSentences("هذا رقمك. مثال: +966 5X"), ["هذا رقمك.", "مثال: +966 5X"]);
  assert.deepEqual(tourSentences("Press {a.b.c}. Then wait."), ["Press {a.b.c}.", "Then wait."]);
  assert.deepEqual(tourSentences("یہ آپ کا ہے۔ دیکھیں؟ ہاں"), ["یہ آپ کا ہے۔", "دیکھیں؟", "ہاں"]);
});
