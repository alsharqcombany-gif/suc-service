import { test } from "node:test";
import assert from "node:assert/strict";
import { accessPlatform, refusalOf } from "./model";

const ANDROID = "Mozilla/5.0 (Linux; Android 15; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15";

test("the installed app and the browser get their own steps", () => {
  assert.equal(accessPlatform({ userAgent: ANDROID, touchPoints: 5, installed: true }), "androidApp");
  assert.equal(accessPlatform({ userAgent: ANDROID, touchPoints: 5, installed: false }), "androidBrowser");
  assert.equal(accessPlatform({ userAgent: IPHONE, touchPoints: 5, installed: true }), "iphoneApp");
  assert.equal(accessPlatform({ userAgent: IPHONE, touchPoints: 5, installed: false }), "iphoneBrowser");
  assert.equal(accessPlatform({ userAgent: MAC, touchPoints: 0, installed: false }), "desktopBrowser");
  assert.equal(accessPlatform({ userAgent: MAC, touchPoints: 0, installed: true }), "desktopApp");
});

test("an iPad that says it is a Mac gets the iPhone steps", () => {
  assert.equal(accessPlatform({ userAgent: MAC, touchPoints: 5, installed: false }), "iphoneBrowser");
});

test("a closed question can be asked again; a blocked one cannot", () => {
  assert.equal(refusalOf("prompt"), "ask");
  assert.equal(refusalOf("denied"), "blocked");
  assert.equal(refusalOf("granted"), "device");
  assert.equal(refusalOf(null), "blocked", "a browser that cannot tell: show the steps");
});
