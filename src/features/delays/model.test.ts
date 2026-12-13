import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_DELAY_SETTINGS, delaySettingsOrDefault, hearsDelay, parseDelaySettings, thresholdsFor } from "./model";

const m = DEFAULT_DELAY_SETTINGS.maintenance;
const round = (value: number) => Math.round(value * 1000) / 1000;
const th = (plan: number | null) => { const t = thresholdsFor(m, plan); return { l1: round(t.l1), l2: round(t.l2), l3: round(t.l3) }; };

test("thresholds reproduce the user's examples (2026-12-13)", () => {
  assert.deepEqual(th(12), { l1: 1, l2: 2, l3: 4 });
  assert.deepEqual(th(72), { l1: 24, l2: 48, l3: 57.6 });
  assert.deepEqual(th(240), { l1: 24, l2: 48, l3: 96 });
  assert.deepEqual(th(null), { l1: 24, l2: 48, l3: 96 });
});

test("caps keep every level before the deadline and in order", () => {
  assert.deepEqual(th(36), { l1: 12, l2: 24, l3: 28.8 });
  assert.deepEqual(th(2), { l1: 0.667, l2: 1.333, l3: 1.6 });
  const tiny = thresholdsFor(m, 0.01);
  assert.ok(tiny.l1 > 0 && tiny.l1 < tiny.l2 && tiny.l2 < tiny.l3);
});

test("settings validation", () => {
  assert.deepEqual(parseDelaySettings(DEFAULT_DELAY_SETTINGS), { ok: true, value: DEFAULT_DELAY_SETTINGS });
  const bad = (maintenance: object, road: object = DEFAULT_DELAY_SETTINGS.road) => parseDelaySettings({ maintenance: { ...m, ...maintenance }, road });
  assert.equal(bad({ bands: [] }).ok, false);
  assert.deepEqual(bad({ bands: [{ maxPlanHours: 24, l1: 2, l2: 1, l3: 4 }, m.bands[1]] }), { ok: false, error: "levels" });
  assert.deepEqual(bad({ bands: [{ ...m.bands[0], maxPlanHours: 48 }, { maxPlanHours: 24, l1: 1, l2: 2, l3: 3 }, m.bands[1]] }), { ok: false, error: "bandOrder" });
  assert.deepEqual(bad({ bands: [m.bands[0], { ...m.bands[1], maxPlanHours: 100 }] }), { ok: false, error: "bands" }, "the last band is open");
  assert.deepEqual(bad({ capsPercent: { l1: 50, l2: 40, l3: 80 } }), { ok: false, error: "caps" });
  assert.deepEqual(bad({ hold: { l1: 0, l2: 1, l3: 2 } }), { ok: false, error: "hold" });
  assert.deepEqual(bad({}, { ...DEFAULT_DELAY_SETTINGS.road, stopMinutes: 0 }), { ok: false, error: "road" });
  // Strings from a form are accepted.
  const fromForm = parseDelaySettings({ maintenance: { ...m, overdueAdminHours: "12" }, road: { ...DEFAULT_DELAY_SETTINGS.road, stopMinutes: "15" } });
  assert.ok(fromForm.ok && fromForm.value.maintenance.overdueAdminHours === 12 && fromForm.value.road.stopMinutes === 15);
  assert.deepEqual(delaySettingsOrDefault({ nonsense: true }), DEFAULT_DELAY_SETTINGS);
});

test("who hears a delay: responsible from L1, Follow-up from L2, Admin at L3", () => {
  const delay = (level: 1 | 2 | 3) => ({ level, responsibleId: "sup", status: "detected" as const });
  assert.equal(hearsDelay("sup", "supervisor", delay(1)), true);
  assert.equal(hearsDelay("other", "supervisor", delay(3)), false);
  assert.equal(hearsDelay("f", "followup", delay(1)), false);
  assert.equal(hearsDelay("f", "followup", delay(2)), true);
  assert.equal(hearsDelay("a", "admin", delay(2)), false);
  assert.equal(hearsDelay("a", "admin", delay(3)), true);
  assert.equal(hearsDelay("sup", "supervisor", { ...delay(1), status: "resolved" }), false);
});
