import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { CONTROL_KEYS, controlsFrom, defaultControls, OFFLINE_CHOICES, offlineRolesOf, parseControlValue, unreadControls, worksInMaintenance } from "./model";

describe("the Developer's switches", () => {
  it("change nothing until one is used", () => {
    assert.deepEqual(controlsFrom([], {}), { maintenance: false, registration: true, messages: true, translation: true, offline: undefined, photo_deletion: false, voice_deletion: false, account_erasure: false });
    const env = { OFFLINE_MODE: "worker", IMAGE_RETENTION_ENABLED: "true", ACCOUNT_ERASURE_ENABLED: "yes" };
    const controls = controlsFrom([], env);
    assert.deepEqual([controls.offline, controls.photo_deletion, controls.voice_deletion, controls.account_erasure], ["worker", true, false, false]);
  });

  it("win over the server's variables once used, both ways", () => {
    const env = { OFFLINE_MODE: "on", IMAGE_RETENTION_ENABLED: "true" };
    const controls = controlsFrom([{ key: "photo_deletion", value: false }, { key: "offline", value: "drain" }, { key: "voice_deletion", value: true }], env);
    assert.deepEqual([controls.photo_deletion, controls.voice_deletion, offlineRolesOf(controls)], [false, true, []]);
  });

  it("ignore a stored value of the wrong kind", () => {
    assert.deepEqual(controlsFrom([{ key: "maintenance", value: "true" }, { key: "offline", value: true }, { key: "other", value: true }], {}), defaultControls({}));
  });

  it("delete nothing and lock nobody out while they cannot be read", () => {
    const controls = unreadControls({ IMAGE_RETENTION_ENABLED: "true", VOICE_RETENTION_ENABLED: "true", ACCOUNT_ERASURE_ENABLED: "true" });
    assert.deepEqual([controls.photo_deletion, controls.voice_deletion, controls.account_erasure, controls.maintenance], [false, false, false, false]);
  });

  it("accept only values that fit", () => {
    for (const key of CONTROL_KEYS.filter((key) => key !== "offline")) {
      assert.equal(parseControlValue(key, false), false);
      for (const bad of ["true", 1, null, undefined, {}]) assert.equal(parseControlValue(key, bad), null, key);
    }
    assert.equal(parseControlValue("offline", ["driver", "worker"]), "worker,driver");
    assert.equal(parseControlValue("offline", [...OFFLINE_CHOICES]), "on");
    assert.equal(parseControlValue("offline", []), "drain", "devices still send what they hold");
    for (const bad of [true, "on", ["developer"], ["worker", "x"], [1]]) assert.equal(parseControlValue("offline", bad), null);
  });

  it("keep only the Admin and the Developer in during maintenance", () => {
    assert.deepEqual((["admin", "developer", "followup", "supervisor", "worker", "driver", "carwash", "applications", null] as const).filter(worksInMaintenance), ["admin", "developer"]);
  });
});
