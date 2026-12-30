import { test } from "node:test";
import assert from "node:assert/strict";
import { parseLastService, parseServiceSettings, serviceNotice, serviceOf, sortServices, type ServiceRecord } from "./model";

const settings = { intervalKm: 5000, leadKm: 500 };
const vehicle = (patch: Partial<ServiceRecord>): ServiceRecord => ({ vehicleId: "v", plate: "1234", lastKm: 10_000, currentKm: 12_000, ...patch });

test("periodic service: near from the lead distance, due at the interval", () => {
  const at = (currentKm: number) => { const { state, leftKm } = serviceOf(vehicle({ currentKm }), settings); return [state, leftKm]; };
  assert.deepEqual(at(12_000), ["ok", 3000]);
  assert.deepEqual(at(14_499), ["ok", 501]);
  assert.deepEqual(at(14_500), ["soon", 500]);
  assert.deepEqual(at(15_000), ["due", 0]);
  assert.deepEqual(at(15_200), ["due", -200]);
});

test("periodic service: unknown is said, never guessed", () => {
  assert.equal(serviceOf(vehicle({ lastKm: null }), settings).state, "unset");
  assert.equal(serviceOf(vehicle({ currentKm: null }), settings).state, "unread");
  assert.equal(serviceOf(vehicle({ lastKm: 0, currentKm: 0 }), settings).leftKm, 5000);
});

test("periodic service: the most overdue vehicle comes first", () => {
  const list = [vehicle({ plate: "ok" }), vehicle({ plate: "unread", currentKm: null }), vehicle({ plate: "unset", lastKm: null }), vehicle({ plate: "soon", currentKm: 14_800 }), vehicle({ plate: "due", currentKm: 15_100 }), vehicle({ plate: "worst", currentKm: 19_000 })];
  assert.deepEqual(sortServices(list.map((item) => serviceOf(item, settings))).map((item) => item.plate), ["worst", "due", "soon", "unset", "ok", "unread"]);
});

test("periodic service: what is typed is checked", () => {
  assert.deepEqual(parseLastService("١٠٬٠٠٠", 12_000), { ok: true, value: 10_000 });
  assert.deepEqual(parseLastService("12001", 12_000), { ok: false, error: "aboveCurrent" });
  assert.deepEqual(parseLastService("12001", null), { ok: true, value: 12_001 });
  for (const value of ["", "abc", -5, null]) assert.deepEqual(parseLastService(value, null), { ok: false, error: "invalidKm" });
  assert.deepEqual(parseServiceSettings("10000", "0"), { ok: true, value: { intervalKm: 10_000, leadKm: 0 } });
  assert.deepEqual(parseServiceSettings("499", "10"), { ok: false, error: "invalidInterval" });
  assert.deepEqual(parseServiceSettings("5000", "5000"), { ok: false, error: "invalidLead" });
});

test("periodic service: a stored reminder is read back", () => {
  assert.deepEqual(serviceNotice("service:due", '{"plate":"1234 ا ب ج","km":200}'), { kind: "due", plate: "1234 ا ب ج", km: 200 });
  assert.deepEqual(serviceNotice("service:soon", "not json"), { kind: "soon", plate: "—", km: 0 });
  assert.equal(serviceNotice("wallet:in", null), null);
});
