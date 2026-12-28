import { test } from "node:test";
import assert from "node:assert/strict";
import { projectRef, readSupabasePlan } from "./supabase-plan";

const ref = "abcdefghijklmnopqrst";
const input = { url: `https://${ref}.supabase.co`, token: " sbp_fc_test " };
type Reply = { status?: number; body?: unknown } | Error;

function supabase(project: Reply, organization: Reply = { body: {} }) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const request = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const reply = url.includes("/organizations/") ? organization : project;
    if (reply instanceof Error) throw reply;
    return new Response(JSON.stringify(reply.body ?? {}), { status: reply.status ?? 200 });
  }) as unknown as typeof fetch;
  return { calls, request };
}
const project = { body: { organization_slug: "my-org" } };

test("the plan comes from the project's organization, read with the token", async () => {
  for (const plan of ["free", "pro", "team"] as const) {
    const { calls, request } = supabase(project, { body: { plan } });
    assert.deepEqual(await readSupabasePlan(input, request), { plan, source: "supabase" });
    assert.deepEqual(calls.map((call) => call.url), [`https://api.supabase.com/v1/projects/${ref}`, "https://api.supabase.com/v1/organizations/my-org"]);
    for (const { init } of calls) {
      assert.equal((init?.headers as Record<string, string>).authorization, "Bearer sbp_fc_test");
      assert.equal(init?.redirect, "error");
    }
  }
});

test("without a token or a Supabase project address nothing is sent", async () => {
  for (const missing of [{ ...input, token: undefined }, { ...input, token: "  " }, { ...input, url: "http://localhost:54321" }, { ...input, url: undefined }]) {
    const { calls, request } = supabase(project, { body: { plan: "pro" } });
    assert.deepEqual(await readSupabasePlan(missing, request), { plan: null, source: "notConnected" });
    assert.equal(calls.length, 0);
  }
});

test("a refused token is told apart from Supabase not answering", async () => {
  for (const status of [401, 403, 404]) {
    assert.equal((await readSupabasePlan(input, supabase({ status }).request)).source, "refused");
    assert.equal((await readSupabasePlan(input, supabase(project, { status }).request)).source, "refused");
  }
  for (const status of [429, 500]) assert.equal((await readSupabasePlan(input, supabase({ status }).request)).source, "unreadable");
  assert.equal((await readSupabasePlan(input, supabase(new Error("network")).request)).source, "unreadable");
});

test("a plan is never guessed: missing, custom or odd answers are unreadable", async () => {
  for (const body of [{}, { plan: "enterprise" }, { plan: null }]) assert.deepEqual(await readSupabasePlan(input, supabase(project, { body }).request), { plan: null, source: "unreadable" });
  const odd = supabase({ body: { organization_slug: "../projects" } }, { body: { plan: "pro" } });
  assert.equal((await readSupabasePlan(input, odd.request)).source, "unreadable");
  assert.equal(odd.calls.length, 1);
});

test("a silent Supabase is given up on", async () => {
  const silent = ((_: string, init?: RequestInit) => new Promise((_resolve, reject) => {
    const hold = setTimeout(() => {}, 5_000);
    init?.signal?.addEventListener("abort", () => { clearTimeout(hold); reject(init.signal?.reason); });
  })) as unknown as typeof fetch;
  assert.equal((await readSupabasePlan(input, silent, 20)).source, "unreadable");
});

test("project ref only from a Supabase address", () => {
  assert.equal(projectRef(`https://${ref}.supabase.co/`), ref);
  assert.equal(projectRef(`https://${ref}.supabase.co.example.com`), null);
  assert.equal(projectRef("https://db.example.com"), null);
});
