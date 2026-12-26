import { test } from "node:test";
import assert from "node:assert/strict";
import { readRememberedLogin, rememberedLoginOptions } from "./remembered-login";

test("remembered sign-in name: usernames, emails and phones as typed, without outer spaces", () => {
  for (const name of ["ahmad.ali", "a@example.com", "+966500000000"]) assert.equal(readRememberedLogin(` ${name} `), name);
});

test("remembered sign-in name: nothing for a missing, empty, overlong or altered value", () => {
  for (const value of [undefined, "", "   ", "a".repeat(255), "a\nb"]) assert.equal(readRememberedLogin(value), undefined);
});

test("remembered sign-in name: persistent and hidden from page scripts", () => {
  const options = rememberedLoginOptions(true);
  assert.equal(options.httpOnly, true);
  assert.equal(options.secure, true);
  assert.equal(options.maxAge, 400 * 24 * 60 * 60);
});
