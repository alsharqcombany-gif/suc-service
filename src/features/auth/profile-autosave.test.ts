import assert from "node:assert/strict";
import { test } from "node:test";
import { birthDateRange, profileFieldError, withProfileField, type AccountProfile, type ProfileError, type ProfileField } from "./profile";
import { ProfileAutosave, TYPING_MS } from "./profile-autosave";

const SAVED: Record<ProfileField, string> = { birthDate: "1996-05-12", phone: "+966556998547", nationality: "SA", address: "", city: "سكاكا", branch: "b1", shift: "s1", idNumber: "" };

function setup(answer: (field: ProfileField, value: string) => Promise<ProfileError | null> = async () => null) {
  const sent: string[] = [];
  const autosave = new ProfileAutosave({
    saved: SAVED,
    check: (field, value) => profileFieldError(field, value, "worker"),
    send: (field, value) => { sent.push(`${field}=${value}`); return answer(field, value); },
  });
  return { autosave, sent };
}

test("a pause in the typing saves the latest value once", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { autosave, sent } = setup();
  autosave.change("city", "عر");
  t.mock.timers.tick(TYPING_MS - 1);
  autosave.change("city", "عرعر");
  t.mock.timers.tick(TYPING_MS - 1);
  assert.deepEqual(sent, []);
  assert.equal(autosave.snapshot().unsaved, true);
  t.mock.timers.tick(1);
  assert.equal(await autosave.flush(), true);
  assert.deepEqual(sent, ["city=عرعر"]);
  assert.equal(autosave.snapshot().notes.city, "saved");
  assert.equal(autosave.snapshot().unsaved, false);
});

test("an incomplete value is not sent, and its reason shows only on leaving the field", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { autosave, sent } = setup();
  autosave.change("birthDate", "0199-05-12");
  t.mock.timers.tick(TYPING_MS);
  assert.equal(autosave.snapshot().notes.birthDate, undefined);
  autosave.change("city", "رفحاء");
  assert.equal(await autosave.flush(), false);
  assert.equal(autosave.snapshot().notes.birthDate, "invalidAge");
  // The other detail is saved all the same.
  assert.deepEqual(sent, ["city=رفحاء"]);
});

test("a value put back as it was is not sent", async () => {
  const { autosave, sent } = setup();
  autosave.change("birthDate", "1996-05-13");
  autosave.change("birthDate", "1996-05-12");
  assert.equal(await autosave.flush(), true);
  assert.deepEqual(sent, []);
  assert.equal(autosave.savedAny, false);
});

test("a change made during a save is sent after it, also when it puts the old value back", async () => {
  let release = () => {};
  const { autosave, sent } = setup((_field, value) => value === "عرعر" ? new Promise((resolve) => { release = () => resolve(null); }) : Promise.resolve(null));
  autosave.change("city", "عرعر");
  const first = autosave.flush();
  await new Promise((resolve) => setImmediate(resolve));
  autosave.change("city", "سكاكا");
  const second = autosave.flush();
  release();
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.deepEqual(sent, ["city=عرعر", "city=سكاكا"]);
});

test("a save that failed is kept and can be tried again", async () => {
  let online = false;
  const { autosave, sent } = setup(async () => { if (!online) throw new Error("offline"); return null; });
  autosave.change("city", "عرعر");
  assert.equal(await autosave.flush(), false);
  assert.equal(autosave.snapshot().notes.city, "failed");
  assert.equal(autosave.snapshot().unsaved, true);
  online = true;
  assert.equal(await autosave.flush(), true);
  assert.equal(sent.length, 2);
});

test("each detail is checked by itself, by role", () => {
  assert.equal(profileFieldError("birthDate", "2999-01-01", "worker"), "invalidAge");
  assert.equal(profileFieldError("birthDate", "", "worker"), "missingFields");
  assert.equal(profileFieldError("phone", "0556998547", "worker"), null);
  assert.equal(profileFieldError("phone", "+96655699", "worker"), "invalidPhone");
  assert.equal(profileFieldError("nationality", " ", "worker"), "missingFields");
  assert.equal(profileFieldError("nationality", "EG", "worker"), null);
  assert.equal(profileFieldError("nationality", "مصري", "worker"), "failed");
  assert.equal(profileFieldError("address", "", "worker"), null);
  assert.equal(profileFieldError("idNumber", "2123456789", "worker"), null);
  assert.equal(profileFieldError("idNumber", "2123456789", "followup"), "invalidIdNumber");
  assert.equal(profileFieldError("branch", "", "worker"), "invalidBranch");
  assert.equal(profileFieldError("branch", "", "admin"), null);
  assert.equal(profileFieldError("branch", "b1", "carwash"), "invalidBranch");
});

test("saving one detail leaves the others as they are", () => {
  const profile: AccountProfile = { age: 75, phone: "+966556998547", nationality: "SA", city: "سكاكا", branch: "سكاكا", branchId: "b1", shift: "صباحي" };
  assert.deepEqual(withProfileField(profile, "phone", "0501234567"), { ...profile, phone: "+966501234567" });
  const withoutCity = { ...profile };
  delete withoutCity.city;
  assert.deepEqual(withProfileField(profile, "city", " "), withoutCity);
  const { max } = birthDateRange();
  assert.deepEqual(withProfileField(profile, "birthDate", max), { ...profile, birthDate: max, age: 18 });
});
