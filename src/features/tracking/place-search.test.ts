import assert from "node:assert/strict";
import { test } from "node:test";
import { matchPlaces, placeSearchUrl, readPlaceResults, searchPlaces, withoutPlaceKind } from "./place-search";

const narjis = { lat: "24.8340701", lon: "46.6801706", display_name: "النرجس, بلدية الشمال, محافظة الرياض, منطقة الرياض, السعودية" };
const answering = (answers: Record<string, unknown>, asked: string[] = []) => (async (url: string) => {
  const query = new URL(url).searchParams.get("q") ?? "";
  asked.push(query);
  return new Response(JSON.stringify(answers[query] ?? []), { status: 200 });
}) as unknown as typeof fetch;

test("a written place is asked for inside the Kingdom, around the person first", () => {
  const url = new URL(placeSearchUrl("النرجس", "ar", { lat: 24.8, lng: 46.7 }));
  assert.equal(url.origin, "https://nominatim.openstreetmap.org");
  assert.equal(url.searchParams.get("countrycodes"), "sa");
  assert.equal(url.searchParams.get("viewbox"), "46.200,25.300,47.200,24.300");
  assert.equal(new URL(placeSearchUrl("النرجس", "ar", null)).searchParams.has("viewbox"), false);
});

test("results get a short name; repeated, broken and outside ones are left out", () => {
  const far = { lat: "51.5", lon: "-0.12", display_name: "London" };
  assert.deepEqual(readPlaceResults([narjis, narjis, far, { lat: 1 }, null]), [{ name: "النرجس، بلدية الشمال، محافظة الرياض", point: { lat: 24.8340701, lng: 46.6801706 } }]);
  assert.deepEqual(readPlaceResults({ error: "x" }), []);
});

test("'حي' is dropped only when the words as written find nothing", async () => {
  assert.equal(withoutPlaceKind("حي النرجس الرياض"), "النرجس الرياض");
  assert.equal(withoutPlaceKind("النرجس"), null);
  assert.equal(withoutPlaceKind("حي"), null);
  const asked: string[] = [];
  const found = await searchPlaces("حي  النرجس الرياض", "ar", null, answering({ "النرجس الرياض": [narjis] }, asked), 0);
  assert.equal(found?.length, 1);
  assert.deepEqual(asked, ["حي النرجس الرياض", "النرجس الرياض"]);
});

test("nothing found is not the same as not reached", async () => {
  assert.deepEqual(await searchPlaces("مكان", "ar", null, answering({}), 0), []);
  assert.equal(await searchPlaces("مكان", "ar", null, (async () => { throw new TypeError("offline"); }) as typeof fetch, 0), null);
  assert.equal(await searchPlaces("مكان", "ar", null, (async () => new Response("", { status: 429 })) as typeof fetch, 0), null);
});

test("branches are found by any part of their name, however it is spelled", () => {
  const branches = [{ name: "جده - البغدادية" }, { name: "الرياض - اليرموك" }, { name: "الرياض - الفلاح" }];
  assert.deepEqual(matchPlaces("جدة", branches), [branches[0]]);
  assert.deepEqual(matchPlaces("حي اليرموك", branches), [branches[1]]);
  assert.equal(matchPlaces("الرياض", branches).length, 2);
  assert.deepEqual(matchPlaces(" ", branches), []);
});
