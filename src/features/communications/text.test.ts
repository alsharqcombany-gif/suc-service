import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveShortMapLink } from "./map-link";
import { isShortMapLink, locationMessage, mapTiles, messageSummary, readMapLink, readPlace, readSharedLocation, splitLinks } from "./text";

const links = (text: string) => splitLinks(text).filter((part) => part.href).map((part) => part.href);

test("splits links from the text around them and loses nothing", () => {
  const text = "انظر https://example.com/a?b=1، ثم (https://example.com/x_(y)).\nوأيضا www.example.org!";
  assert.deepEqual(links(text), ["https://example.com/a?b=1", "https://example.com/x_(y)", "https://www.example.org"]);
  assert.equal(splitLinks(text).map((part) => part.text).join(""), text);
  assert.deepEqual(splitLinks("no link"), [{ text: "no link", href: null }]);
});

test("only http and https links are clickable", () => {
  assert.deepEqual(links("javascript:alert(1) data:text/html,x file:///etc/passwd ftp://a.b http://localhost"), []);
});

test("reads the place from the usual map links", () => {
  const at = (url: string) => readMapLink(url)?.point;
  const riyadh = { lat: 24.7136, lng: 46.6753 };
  assert.deepEqual(at("https://www.google.com/maps?q=24.7136,46.6753"), riyadh);
  assert.deepEqual(at("https://maps.google.com/?q=24.7136,46.6753"), riyadh);
  assert.deepEqual(at("https://maps.google.com/maps?q=24.7136%2C46.6753&z=17&hl=en"), riyadh);
  assert.deepEqual(at("https://www.google.com/maps/search/?api=1&query=24.7136,46.6753"), riyadh);
  assert.deepEqual(at("https://www.google.com/maps/search/24.7136,+46.6753?entry=tts"), riyadh);
  assert.deepEqual(at("https://www.google.com.sa/maps/@24.7136,46.6753,15z"), riyadh);
  assert.deepEqual(at("https://maps.apple.com/?ll=24.7136,46.6753"), riyadh);
});

test("a place link gives its name and its own pin, not the centre of the view", () => {
  const place = readMapLink("https://www.google.com/maps/place/Kingdom+Centre/@24.7,46.6,17z/data=!3m1!4b1!4m6!3m5!1s0x0!8m2!3d24.7114!4d46.6744");
  assert.deepEqual(place?.point, { lat: 24.7114, lng: 46.6744 });
  assert.equal(place?.name, "Kingdom Centre");
  assert.equal(readMapLink("https://www.google.com/maps/place/24%C2%B042'49.0%22N+46%C2%B040'31.1%22E/@24.7136,46.6753,17z")?.name, null);
});

test("links that are not a map place stay ordinary links", () => {
  for (const url of [
    "https://www.google.com/search?q=24.7136,46.6753", "https://google.evil.com/maps?q=24.7,46.6", "https://google.xyz/maps?q=24.7,46.6",
    "https://example.com/maps?q=24.7,46.6", "https://www.google.com/maps", "https://www.google.com/maps?q=99,46.6", "https://www.google.com/maps?q=Riyadh",
  ]) assert.equal(readMapLink(url), null, url);
});

test("short links are recognised by exact host only", () => {
  assert.equal(isShortMapLink("https://maps.app.goo.gl/AbCd123"), true);
  assert.equal(isShortMapLink("https://goo.gl/maps/AbCd123"), true);
  for (const url of ["https://goo.gl/AbCd", "http://maps.app.goo.gl/x", "https://maps.app.goo.gl.evil.com/x", "https://maps.app.goo.gl:8443/x", "https://a@maps.app.goo.gl/x", "https://evil.com/?u=maps.app.goo.gl/x"]) {
    assert.equal(isShortMapLink(url), false, url);
  }
  assert.deepEqual(readMapLink("https://maps.app.goo.gl/AbCd123")?.point, null);
});

test("a location message round-trips, and keeps the text around the link", () => {
  const sent = locationMessage({ lat: 24.71361234, lng: 46.67531234 });
  assert.deepEqual(readSharedLocation(sent), { location: { url: sent, point: { lat: 24.713612, lng: 46.675312 }, name: null }, text: "" });
  assert.equal(readSharedLocation(`السيارة هنا\n${sent}`)?.text, "السيارة هنا");
  assert.equal(readSharedLocation("24.7136,46.6753"), null);
});

test("map tiles cover the whole picture", () => {
  const tiles = mapTiles({ lat: 24.7136, lng: 46.6753 }, 15, 300, 160);
  assert.ok(tiles.length >= 2 && tiles.length <= 6);
  assert.ok(Math.min(...tiles.map((tile) => tile.left)) <= -150 && Math.max(...tiles.map((tile) => tile.left + 256)) >= 150);
  assert.ok(Math.min(...tiles.map((tile) => tile.top)) <= -80 && Math.max(...tiles.map((tile) => tile.top + 256)) >= 80);
  // Known tile of central Riyadh at zoom 15.
  assert.ok(tiles.some((tile) => tile.url === "https://tile.openstreetmap.org/15/20632/14061.png"), tiles.map((tile) => tile.url).join(" "));
});

test("lists and notifications name a location instead of showing its link", () => {
  assert.equal(messageSummary("https://www.google.com/maps?q=24.7136,46.6753", "Location"), "📍 Location");
  assert.equal(messageSummary("مرحبا", "Location"), "مرحبا");
});

const redirects = (map: Record<string, string>, seen: string[] = []) => (async (input: string) => {
  seen.push(input);
  return new Response(null, { status: map[input] ? 302 : 200, headers: map[input] ? { location: map[input] } : {} });
}) as unknown as typeof fetch;

test("a short link is followed to its place", async () => {
  const short = "https://maps.app.goo.gl/abc";
  assert.deepEqual((await resolveShortMapLink(short, redirects({ [short]: "https://www.google.com/maps/place/Depot/@24.7136,46.6753,17z" })))?.point, { lat: 24.7136, lng: 46.6753 });
  assert.deepEqual((await resolveShortMapLink(short, redirects({ [short]: `https://consent.google.com/m?continue=${encodeURIComponent("https://www.google.com/maps?q=24.7136,46.6753")}` })))?.point, { lat: 24.7136, lng: 46.6753 });
});

test("a short link never makes the server request another host, and never loops", async () => {
  const short = "https://maps.app.goo.gl/abc";
  for (const target of ["http://169.254.169.254/latest", "https://evil.com/", "http://www.google.com/maps", "https://localhost/"]) {
    const seen: string[] = [];
    assert.equal(await resolveShortMapLink(short, redirects({ [short]: target }, seen)), null);
    assert.deepEqual(seen, [short], target);
  }
  const seen: string[] = [];
  assert.equal(await resolveShortMapLink(short, redirects({ [short]: short }, seen)), null);
  assert.equal(seen.length, 4);
});

test("a pasted place: coordinates, a link, or a link inside a message", () => {
  assert.deepEqual(readPlace(" 24.7136, 46.6753 ")?.point, { lat: 24.7136, lng: 46.6753 });
  assert.deepEqual(readPlace("https://www.google.com/maps?q=24.7136,46.6753")?.point, { lat: 24.7136, lng: 46.6753 });
  assert.deepEqual(readPlace("لوكيشن https://maps.app.goo.gl/AbCd123\nرقم العميل"), { url: "https://maps.app.goo.gl/AbCd123", point: null, name: null });
  for (const text of ["", "الرياض", "99, 46", "https://example.com/24.7,46.6"]) assert.equal(readPlace(text), null);
});
