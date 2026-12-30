import assert from "node:assert/strict";
import { test } from "node:test";
import { findRoad, readRoad, roadUrl } from "./road";

const riyadh = { lat: 24.713612345, lng: 46.675312345 };
const narjis = { lat: 24.83, lng: 46.68 };
const sakaka = { lat: 29.97, lng: 40.2 };
const answer = { code: "Ok", routes: [{ geometry: { type: "LineString", coordinates: [[46.6753, 24.7136], [46.67, 24.75], [46.68, 24.83]] } }] };

test("the road is asked for with rounded points, longitude first, and without small turns when far", () => {
  assert.match(roadUrl(riyadh, narjis), /\/46\.6753,24\.7136;46\.6800,24\.8300\?overview=full&geometries=geojson$/);
  assert.match(roadUrl(riyadh, sakaka), /overview=simplified/);
});

test("the points of an answer are read; anything else is no road", () => {
  assert.deepEqual(readRoad(answer)?.[1], { lat: 24.75, lng: 46.67 });
  for (const wrong of [null, {}, { routes: [] }, { code: "NoRoute" }, { routes: [{ geometry: { coordinates: [["a", 1], [2, 3]] } }] }, { routes: [{ geometry: { coordinates: [[1, 2]] } }] }]) assert.equal(readRoad(wrong), null);
});

test("no connection, a refusal, and a cancelled question give no road", async () => {
  assert.equal((await findRoad(riyadh, narjis, undefined, (async () => Response.json(answer)) as typeof fetch))?.length, 3);
  assert.equal(await findRoad(riyadh, narjis, undefined, (async () => new Response("", { status: 429 })) as typeof fetch), null);
  assert.equal(await findRoad(riyadh, narjis, undefined, (async () => { throw new TypeError("offline"); }) as typeof fetch), null);
  assert.equal(await findRoad(riyadh, narjis, AbortSignal.abort(), (async (_url: string, init: RequestInit) => { init.signal?.throwIfAborted(); return Response.json(answer); }) as typeof fetch), null);
});
