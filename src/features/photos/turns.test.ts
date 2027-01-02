import assert from "node:assert/strict";
import { test } from "node:test";
import { photoTurns, subscribeToTurns, turnPhoto } from "./turns";

const signed = (path: string, token: string) => `https://project.supabase.co/storage/v1/object/sign/work-photos/${path}?token=${token}`;

test("a turned photo stays turned when the page reads it again with a new address", () => {
  turnPhoto(signed("a.jpg", "first"));
  assert.equal(photoTurns(signed("a.jpg", "second")), 1);
  assert.equal(photoTurns(signed("b.jpg", "first")), 0);
});

test("other addresses are told apart by all of what is in them", () => {
  turnPhoto("/api/photo?id=1");
  assert.equal(photoTurns("/api/photo?id=1"), 1);
  assert.equal(photoTurns("/api/photo?id=2"), 0);
});

test("the open viewer is told of each turn until it closes", () => {
  let told = 0;
  const stop = subscribeToTurns(() => { told += 1; });
  turnPhoto("blob:one");
  turnPhoto("blob:one");
  stop();
  turnPhoto("blob:one");
  assert.equal(told, 2);
  assert.equal(photoTurns("blob:one"), 3);
});
