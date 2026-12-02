// 02 step 21b (A-38, A-39): unit tests for the single compensation path of console-admin account.create_or_attach.
// Pure Deno, no stack needed (collected by `test:functions` / ci.yml like single-flight.test.ts).
// Interface (builder implements in ./compensate.ts):
//   export async function compensateCreated(
//     userId: string,
//     deps: {
//       profileExists: (id: string) => Promise<boolean | 'error'>; // profiles row with id = userId (commit marker)
//       deleteUser: (id: string) => Promise<{ error: unknown }>;    // GoTrue admin deleteUser
//       log: (...args: unknown[]) => void;                          // console.error in production
//     },
//   ): Promise<'kept' | 'deleted' | 'skipped' | 'delete_failed'>
// Rules (A-39): profile present → 'kept', never delete; provably absent → delete once → 'deleted'; read failed or threw
// → no delete, 'skipped', a log line with the user id only; delete error or throw → 'delete_failed', logged.
// It never throws, and no log argument may carry a phone (GoTrue/PostgREST messages can echo one; A-41).
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { compensateCreated } from './compensate.ts';

const ID = '0b6f3c1e-4d2a-4e8b-9c7d-1a2b3c4d5e6f';
// Test number (docs/test-data.md: +91 90000 0xxxx); used only inside fake error messages.
const PHONE = '+919000001234';
const phoneError = () => new Error(`A user with this phone number (${PHONE}) has already been registered`);

type Fakes = {
  deletes: string[];
  logs: unknown[][];
  deps: Parameters<typeof compensateCreated>[1];
};

function fakes(
  profileExists: (id: string) => Promise<boolean | 'error'>,
  deleteUser: (id: string) => Promise<{ error: unknown }> = () => Promise.resolve({ error: null }),
): Fakes {
  const deletes: string[] = [];
  const logs: unknown[][] = [];
  return {
    deletes,
    logs,
    deps: {
      profileExists,
      deleteUser: (id: string) => {
        deletes.push(id);
        return deleteUser(id);
      },
      log: (...args: unknown[]) => {
        logs.push(args);
      },
    },
  };
}

/** Everything a log argument could print: Error name/message/stack/cause, objects as JSON, the rest as String. */
function printable(v: unknown): string {
  if (v instanceof Error) return `${v.name} ${v.message} ${v.stack ?? ''} ${printable((v as { cause?: unknown }).cause)}`;
  if (v !== null && typeof v === 'object') {
    try {
      return JSON.stringify(v);
    } catch {
      return String(v);
    }
  }
  return String(v);
}
const logText = (logs: unknown[][]) => logs.map((args) => args.map(printable).join(' ')).join('\n');

function assertNoPhone(logs: unknown[][], label: string) {
  const text = logText(logs);
  assert(!text.includes('+91'), `${label}: a log argument holds a +91 value: ${text}`);
  assert(!text.includes(PHONE.slice(3)), `${label}: a log argument holds the phone digits: ${text}`);
}

/** Calls compensateCreated and fails the test (instead of propagating) if it throws. */
async function run(f: Fakes, label: string) {
  try {
    return await compensateCreated(ID, f.deps);
  } catch (e) {
    throw new Error(`${label}: compensateCreated threw (${printable(e)}); it must never throw`);
  }
}

Deno.test('profile exists (SQL committed) → kept; deleteUser not called', async () => {
  const seen: string[] = [];
  const f = fakes((id) => {
    seen.push(id);
    return Promise.resolve(true);
  });
  assertEquals(await run(f, 'kept'), 'kept');
  assertEquals(seen, [ID], 'profile probed once, by the created user id');
  assertEquals(f.deletes, [], 'a committed account is never deleted');
  assertNoPhone(f.logs, 'kept');
});

Deno.test('profile absent → deleteUser(id) called exactly once → deleted', async () => {
  const f = fakes(() => Promise.resolve(false));
  assertEquals(await run(f, 'deleted'), 'deleted');
  assertEquals(f.deletes, [ID], 'deleteUser called once with the created id');
  assertNoPhone(f.logs, 'deleted');
});

Deno.test("profile read returns 'error' → skipped; no delete; exactly one log call containing the user id", async () => {
  const f = fakes(() => Promise.resolve('error' as const));
  assertEquals(await run(f, 'read error'), 'skipped');
  assertEquals(f.deletes, [], 'no delete when the commit state is unknown');
  assertEquals(f.logs.length, 1, `one log call (got ${f.logs.length}: ${logText(f.logs)})`);
  assert(logText(f.logs).includes(ID), 'the log line holds the user id (runbook)');
  assertNoPhone(f.logs, 'read error');
});

Deno.test('profile read throws (async rejection or synchronous throw, phone-shaped message) → skipped; no delete; logged with the id; no phone in the log', async () => {
  const throwers: [string, (id: string) => Promise<boolean | 'error'>][] = [
    ['async rejection', () => Promise.reject(phoneError())],
    ['synchronous throw', () => {
      throw phoneError();
    }],
    ['non-Error rejection', () => Promise.reject(`fetch failed for ${PHONE}`)],
  ];
  for (const [label, profileExists] of throwers) {
    const f = fakes(profileExists);
    assertEquals(await run(f, label), 'skipped', label);
    assertEquals(f.deletes, [], `${label}: no delete`);
    assert(f.logs.length >= 1, `${label}: logged`);
    assert(logText(f.logs).includes(ID), `${label}: the log holds the user id`);
    assertNoPhone(f.logs, label);
  }
});

Deno.test('deleteUser returns an error → delete_failed, no throw, logged; no phone in the log', async () => {
  const f = fakes(() => Promise.resolve(false), () => Promise.resolve({ error: Object.assign(phoneError(), { status: 500 }) }));
  assertEquals(await run(f, 'delete error'), 'delete_failed');
  assertEquals(f.deletes, [ID], 'delete attempted once');
  assert(f.logs.length >= 1, 'logged');
  assertNoPhone(f.logs, 'delete error');
});

Deno.test('deleteUser throws (async rejection or synchronous throw) → delete_failed, no throw, logged; no phone in the log', async () => {
  const throwers: [string, (id: string) => Promise<{ error: unknown }>][] = [
    ['async rejection', () => Promise.reject(phoneError())],
    ['synchronous throw', () => {
      throw phoneError();
    }],
  ];
  for (const [label, deleteUser] of throwers) {
    const f = fakes(() => Promise.resolve(false), deleteUser);
    assertEquals(await run(f, label), 'delete_failed', label);
    assertEquals(f.deletes, [ID], `${label}: delete attempted once`);
    assert(f.logs.length >= 1, `${label}: logged`);
    assertNoPhone(f.logs, label);
  }
});
