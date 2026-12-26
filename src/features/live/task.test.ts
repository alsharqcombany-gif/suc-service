import assert from "node:assert/strict";
import test from "node:test";
import type { LiveSignal } from "./model";
import { LiveTask, NOT_NOW, type LiveEnv, type LiveState, type LiveTaskOptions } from "./task";

/** A clock moved by hand. */
function world() {
  let now = 0;
  let next = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  const env = {
    now: () => now,
    setTimeout: (run: () => void, ms: number) => { timers.set(++next, { at: now + ms, run }); return next; },
    clearTimeout: (timer: unknown) => { timers.delete(timer as number); },
    random: () => 0.5,
    visible: () => state.visible,
    state: () => state.live,
  } satisfies LiveEnv;
  const state = { visible: true, live: "live" as LiveState };
  const go = async (until: number) => {
    for (;;) {
      await new Promise((resolve) => setImmediate(resolve));
      const due = [...timers].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      now = due[1].at;
      due[1].run();
    }
    now = until;
  };
  return { env, state, go };
}

const signal = (id: string, wide = false): LiveSignal => ({ area: "fleet", id, wide, refs: null, branch: null, chat: null });

function start(options: Partial<LiveTaskOptions> = {}, lastReadAt: number | null = 0) {
  const { env, state, go } = world();
  const runs: { at: number; ids: (string | null)[] | null }[] = [];
  const task = new LiveTask(env, {
    wants: () => true, minGapMs: 0, baseMs: null, liveMs: null, ...options,
    run: (signals) => { runs.push({ at: env.now(), ids: signals && signals.map((entry) => entry.id) }); return options.run?.(signals); },
  }, lastReadAt);
  task.update();
  return { task, state, go, runs };
}

test("a burst becomes one read, almost at once", async () => {
  const { task, go, runs } = start();
  await go(1_000);
  task.signal(signal("a"));
  await go(1_020);
  task.signal(signal("b"));
  await go(5_000);
  assert.deepEqual(runs, [{ at: 1_050, ids: ["a", "b"] }]);
});

test("a change during a read is read once more, never dropped", async () => {
  let finish: () => void = () => undefined;
  const { task, go, runs } = start({ run: () => new Promise<void>((resolve) => { finish = resolve; }) });
  task.signal(signal("a"));
  await go(100);
  task.signal(signal("b"));
  task.signal(signal("c"));
  await go(200);
  assert.equal(runs.length, 1);
  finish();
  await go(300);
  assert.deepEqual(runs.map((run) => run.ids), [["a"], ["b", "c"]]);
});

test("changes for many readers are spread and kept further apart; one's own is not", async () => {
  const { task, go, runs } = start({ minGapMs: 1_000, wideGapMs: 10_000 });
  await go(20_000);
  task.signal(signal("a", true));
  await go(21_000);
  task.signal(signal("b", true));
  await go(22_000);
  task.signal(signal("mine"));
  await go(40_000);
  assert.deepEqual(runs, [{ at: 20_550, ids: ["a"] }, { at: 22_000, ids: ["b", "mine"] }]);
});

test("the timer is slow with a live connection, normal without, and rests while joining", async () => {
  const { task, state, go, runs } = start({ baseMs: 30_000, liveMs: 120_000 });
  await go(119_000);
  assert.equal(runs.length, 0);
  await go(121_000);
  assert.deepEqual(runs, [{ at: 120_000, ids: null }]);
  state.live = "waiting";
  task.update();
  await go(300_000);
  assert.equal(runs.length, 1);
  state.live = "down";
  task.update();
  await go(361_000);
  assert.deepEqual(runs.slice(1).map((run) => run.at), [300_000, 330_000, 360_000]);
});

test("hidden: nothing at all; shown again: one read when something changed", async () => {
  const { task, state, go, runs } = start({ baseMs: 10_000, liveMs: 10_000 });
  state.visible = false;
  task.update();
  task.signal(signal("a"));
  task.signal(signal("b"));
  await go(600_000);
  assert.equal(runs.length, 0);
  state.visible = true;
  task.update();
  await go(600_100);
  assert.deepEqual(runs, [{ at: 600_000, ids: null }]);
});

test("waits while a form is being filled in, then reads", async () => {
  let idle = false;
  const { task, go, runs } = start({ ready: () => idle });
  task.signal(signal("a"));
  await go(20_000);
  assert.equal(runs.length, 0);
  idle = true;
  await go(22_000);
  assert.deepEqual(runs.map((run) => run.ids), [["a"]]);
});

test("missed changes and very many changes read everything; unwanted ones nothing", async () => {
  const missed = start();
  missed.task.signal(signal("a"));
  missed.task.signal(null);
  await missed.go(2_000);
  assert.deepEqual(missed.runs.map((run) => run.ids), [null]);
  const many = start();
  for (let i = 0; i < 60; i += 1) many.task.signal(signal(String(i)));
  await many.go(2_000);
  assert.deepEqual(many.runs.map((run) => run.ids), [null]);
  const other = start({ wants: () => false });
  other.task.signal(signal("a"));
  await other.go(2_000);
  assert.equal(other.runs.length, 0);
});

test("a read put off while a form is filled in runs with its changes once the form is done", async () => {
  let busy = true;
  const done: (readonly (string | null)[] | null)[] = [];
  const { task, go } = start({ run: (signals) => {
    if (busy) return Promise.resolve(NOT_NOW);
    done.push(signals && signals.map((item) => item.id));
  } });
  task.signal(signal("a"));
  await go(5_000);
  task.signal(signal("b"));
  await go(10_000);
  assert.deepEqual(done, []);
  busy = false;
  await go(12_000);
  assert.deepEqual(done, [["a", "b"]]);
  await go(60_000);
  assert.equal(done.length, 1);
});

test("a failed read does not stop the next one; nothing runs after stop", async () => {
  const { task, go, runs } = start({ baseMs: 1_000, liveMs: 1_000, run: () => Promise.reject(new Error("offline")) });
  await go(2_500);
  assert.equal(runs.length, 2);
  task.stop();
  task.signal(signal("a"));
  await go(10_000);
  assert.equal(runs.length, 2);
});

test("data read by something else postpones the timer; no data yet reads at once", async () => {
  const fresh = start({ baseMs: 10_000, liveMs: 10_000, freshAt: () => 9_000 });
  await fresh.go(18_000);
  assert.equal(fresh.runs.length, 0);
  const first = start({}, null);
  await first.go(0);
  assert.deepEqual(first.runs, [{ at: 0, ids: null }]);
});
