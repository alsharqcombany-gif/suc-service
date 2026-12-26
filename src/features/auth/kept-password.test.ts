import assert from "node:assert/strict";
import { test } from "node:test";
import { openPassword, sealPassword } from "./kept-password";

const SECRET = "test-secret-of-the-server";

test("a kept password opens with the same secret, Arabic and symbols included", () => {
  for (const password of ["Pass-1234", "كلمة سر ١٢٣", "a\"\\b  "]) {
    assert.deepEqual(openPassword(SECRET, sealPassword(SECRET, "user@example.com", password)), { login: "user@example.com", password });
  }
});

test("the cookie shows neither the name, the password nor its length, and differs every time", () => {
  const short = sealPassword(SECRET, "user", "12345678")!;
  const long = sealPassword(SECRET, "user", "x".repeat(200))!;
  assert.equal(short.length, long.length);
  assert.ok(short.length < 4096 - 200);
  assert.ok(!Buffer.from(short.slice(3), "base64url").includes("12345678"));
  assert.notEqual(short, sealPassword(SECRET, "user", "12345678"));
});

test("another secret, an altered value or no value opens nothing", () => {
  const sealed = sealPassword(SECRET, "user", "12345678")!;
  assert.equal(openPassword("another", sealed), undefined);
  assert.equal(openPassword(undefined, sealed), undefined);
  const bytes = Buffer.from(sealed.slice(3), "base64url");
  bytes[bytes.length - 1] ^= 1;
  assert.equal(openPassword(SECRET, `v1.${bytes.toString("base64url")}`), undefined);
  for (const value of [undefined, "", "v1.", "v2.abc", "12345678"]) assert.equal(openPassword(SECRET, value), undefined);
});

test("nothing is kept without a secret, or when it is too long", () => {
  assert.equal(sealPassword(undefined, "user", "12345678"), undefined);
  assert.equal(sealPassword(SECRET, "user", ""), undefined);
  assert.equal(sealPassword(SECRET, "user", "x".repeat(2000)), undefined);
});
