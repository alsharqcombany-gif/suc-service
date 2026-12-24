import assert from "node:assert/strict";
import test from "node:test";
import { purgeDueAccounts, type AccountPurgeClient } from "./purge";

function fake(options: { due: string[]; files?: Record<string, string[]>; restored?: string[]; failRemove?: string[]; failPurge?: string[]; failList?: boolean }) {
  const calls: string[] = [];
  const client: AccountPurgeClient = {
    async rpc(fn, args) {
      if (fn === "account_purge_due") return options.failList ? { data: null, error: { code: "57014" } } : { data: options.due, error: null };
      const id = String(args.p_user);
      calls.push(`erase ${id}`);
      if (options.failPurge?.includes(id)) return { data: null, error: { code: "XX000" } };
      return { data: !options.restored?.includes(id), error: null };
    },
    storage: {
      from: (bucket) => ({
        async list(folder) { return { data: (options.files?.[folder] ?? []).map((name) => ({ name })), error: null }; },
        async remove(paths) {
          calls.push(`remove ${bucket} ${paths.join(",")}`);
          return { error: options.failRemove?.some((id) => paths[0]?.startsWith(id)) ? { message: "down" } : null };
        },
      }),
    },
  };
  return { client, calls };
}

test("the picture is removed before the account is erased", async () => {
  const { client, calls } = fake({ due: ["a", "b"], files: { a: ["1.jpg", "2.jpg"] } });
  assert.deepEqual(await purgeDueAccounts(client, { deadline: Infinity }), { erased: 2, failed: 0, complete: true });
  assert.deepEqual(calls, ["remove profile-pictures a/1.jpg,a/2.jpg", "erase a", "erase b"]);
});

test("an account whose picture could not be removed is not erased, and the others still are", async () => {
  const failures: string[] = [];
  const { client, calls } = fake({ due: ["a", "b", "c"], files: { a: ["1.jpg"] }, failRemove: ["a"], failPurge: ["b"] });
  const result = await purgeDueAccounts(client, { deadline: Infinity, onError: (id, step) => failures.push(`${id}: ${step}`) });
  assert.deepEqual(result, { erased: 1, failed: 2, complete: false });
  assert.ok(!calls.includes("erase a"));
  assert.deepEqual(failures, ["a: picture remove", "b: erase XX000"]);
});

test("an account restored in the meantime is not counted as erased", async () => {
  const { client } = fake({ due: ["a"], restored: ["a"] });
  assert.deepEqual(await purgeDueAccounts(client, { deadline: Infinity }), { erased: 0, failed: 0, complete: true });
});

test("stops at the deadline and leaves the rest for the next run", async () => {
  const { client, calls } = fake({ due: ["a", "b"] });
  let time = 0;
  assert.deepEqual(await purgeDueAccounts(client, { deadline: 1, now: () => time++ }), { erased: 1, failed: 0, complete: false });
  assert.deepEqual(calls, ["erase a"]);
});

test("a failed listing is an error, never an empty run", async () => {
  await assert.rejects(purgeDueAccounts(fake({ due: [], failList: true }).client, { deadline: Infinity }), /57014/);
});
