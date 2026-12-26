import assert from "node:assert/strict";
import { test } from "node:test";
import { FormsInHand, SENT_MS, TOUCHED_MS } from "./editing";

const form = () => ({ isConnected: true });

test("a touched form is in hand until it is closed, cleared or long forgotten", () => {
  const forms = new FormsInHand();
  assert.equal(forms.any(0), false);
  const closed = form();
  forms.touched(closed, 0);
  assert.equal(forms.any(TOUCHED_MS - 1), true);
  closed.isConnected = false;
  assert.equal(forms.any(1), false);

  const cleared = form();
  forms.touched(cleared, 0);
  forms.cleared(cleared);
  assert.equal(forms.any(1), false);

  forms.touched(form(), 0);
  assert.equal(forms.any(TOUCHED_MS), false);
});

test("a sent form is held briefly, and again when it is corrected", () => {
  const forms = new FormsInHand();
  const sent = form();
  forms.touched(sent, 0);
  forms.sent(sent, 1_000);
  assert.equal(forms.any(1_000 + SENT_MS - 1), true);
  forms.touched(sent, 2_000);
  assert.equal(forms.any(1_000 + SENT_MS), true, "corrected after a refusal");
  forms.sent(sent, 3_000);
  assert.equal(forms.any(3_000 + SENT_MS), false);
});

test("a text box standing alone is in hand only while it holds text", () => {
  const forms = new FormsInHand();
  const box = { isConnected: true, value: "note" };
  forms.touched(box, 0);
  assert.equal(forms.any(1), true);
  box.value = "";
  assert.equal(forms.any(2), false);
});
