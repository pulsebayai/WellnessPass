// Issue #11 / D-26: unit tests for the per-key single-flight used by pin-login so that bcrypt runs at most
// once at a time per user per worker. Pure Deno, no stack needed.
// Interface (builder implements in ./single-flight.ts):
//   export function singleFlight<T>(key: string, fn: () => Promise<T>): Promise<T>
//     Calls with the same key run strictly one after another in call order (FIFO); different keys run
//     concurrently; each caller gets its own fn's result or error; a rejection (or a synchronous throw in fn)
//     does not block later calls; the key's map entry is removed once its queue is idle.
//   export function activeKeys(): number   // number of keys currently held in the module-level map
import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1';
import { activeKeys, singleFlight } from './single-flight.ts';

// Let every pending microtask and promise chain settle.
const tick = () => new Promise<void>((r) => setTimeout(r, 0));

function deferred<T = void>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

let n = 0;
const freshKey = () => `user-${++n}`;

Deno.test('same key: calls run one at a time, in call order', async () => {
  const key = freshKey();
  const log: string[] = [];
  const gates = [deferred(), deferred(), deferred()];
  const results = gates.map((g, i) =>
    singleFlight(key, async () => { log.push(`start ${i}`); await g.promise; log.push(`end ${i}`); return i; }));
  await tick();
  assertEquals(log, ['start 0'], 'only the first call runs while it is in flight');
  gates[2]!.resolve(); // releasing a later gate early must not let it jump the queue
  await tick();
  assertEquals(log, ['start 0']);
  gates[0]!.resolve();
  await tick();
  assertEquals(log, ['start 0', 'end 0', 'start 1']);
  gates[1]!.resolve();
  await tick();
  assertEquals(log, ['start 0', 'end 0', 'start 1', 'end 1', 'start 2', 'end 2']);
  assertEquals(await Promise.all(results), [0, 1, 2], 'each caller gets its own result');
});

Deno.test('different keys run concurrently (overlap in time)', async () => {
  const a = deferred(), b = deferred();
  const started: string[] = [];
  const pa = singleFlight(freshKey(), async () => { started.push('a'); await a.promise; return 'a'; });
  const pb = singleFlight(freshKey(), async () => { started.push('b'); await b.promise; return 'b'; });
  await tick();
  assertEquals(started.sort(), ['a', 'b'], 'both keys started before either finished');
  b.resolve(); a.resolve();
  assertEquals(await Promise.all([pa, pb]), ['a', 'b']);
});

Deno.test('a rejection reaches only its caller and does not block the queue', async () => {
  const key = freshKey();
  const p1 = singleFlight(key, () => Promise.reject(new Error('boom')));
  const p2 = singleFlight(key, async () => 'second');
  await assertRejects(() => p1, Error, 'boom');
  assertEquals(await p2, 'second');
});

Deno.test('a synchronous throw inside fn rejects its caller and does not block the queue', async () => {
  const key = freshKey();
  const p1 = singleFlight(key, (() => { throw new Error('sync boom'); }) as () => Promise<never>);
  const p2 = singleFlight(key, async () => 'after');
  await assertRejects(() => p1, Error, 'sync boom');
  assertEquals(await p2, 'after');
});

Deno.test('map entry is removed once a key is idle (including after a rejection)', async () => {
  const before = activeKeys();
  const key = freshKey();
  const g = deferred();
  const p1 = singleFlight(key, async () => { await g.promise; });
  const p2 = singleFlight(key, () => Promise.reject(new Error('x')));
  await tick();
  assertEquals(activeKeys(), before + 1, 'one entry per busy key, not per call');
  g.resolve();
  await p1;
  await assertRejects(() => p2);
  await tick();
  assertEquals(activeKeys(), before, 'idle key cleaned up');
  // a later call on the same key still works after cleanup
  assertEquals(await singleFlight(key, async () => 7), 7);
  await tick();
  assertEquals(activeKeys(), before);
});

// Simulation of pin-login under D-26: a burst of 20 wrong PINs for one user. Each attempt, once it holds the
// flight, re-reads the lock and returns 423 without comparing if locked; otherwise "bcrypt compares" and
// records a failure (lock after 5, like pin_attempt()).
function fakeUser() {
  const s = { failed: 0, locked: false, compares: 0 };
  const attempt = async (): Promise<number> => {
    if (s.locked) return 423;
    s.compares++;
    await new Promise((r) => setTimeout(r, 1)); // simulated bcrypt + pin_attempt round trip
    s.failed++;
    if (s.failed >= 5) s.locked = true;
    return 401;
  };
  return { s, attempt };
}

Deno.test('simulation: 20 concurrent wrong PINs for one user cost at most 5 compares', async () => {
  const { s, attempt } = fakeUser();
  const key = freshKey();
  const statuses = await Promise.all(Array.from({ length: 20 }, () => singleFlight(key, attempt)));
  assert(s.compares <= 5, `at most 5 compares (got ${s.compares})`);
  assertEquals(statuses.filter((x: number) => x === 401).length, 5, `statuses ${JSON.stringify(statuses)}`);
  assertEquals(statuses.filter((x: number) => x === 423).length, 15, `statuses ${JSON.stringify(statuses)}`);
});

Deno.test('simulation control: without single-flight the same burst compares 20 times', async () => {
  const { s, attempt } = fakeUser();
  await Promise.all(Array.from({ length: 20 }, () => attempt()));
  assertEquals(s.compares, 20, 'the simulation is meaningful: the cost comes from concurrency');
});
