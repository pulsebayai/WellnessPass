// 08-B step B7 (plan-08b B7 "tests first"; spec-08b.md API §1 and §5, AC-B7, UX-AC-B2; D-22, D-30; architect plan
// review F-4). The four menu server actions `addMenuItem`, `renameMenuItem`, `setMenuItemActive`, `reorderMenuItems`.
// Check order (B7 interface, F-4): `admit()` → shape checks, complete list: `idempotencyKey`, `centerId`, `itemId` and
// every array entry are UUID strings; `kind` ∈ MENU_ITEM_KINDS ('tea_flavor', 'tea_temperature', 'shake'); `active` is
// a boolean; `label` and `expectedLabel` are strings; `expectedItemIds` and `itemIds` are arrays of 1–50 entries,
// unique case-insensitively (the console-admin rule); anything else → `{ok:false, code:'invalid_request'}` with 0
// console-admin calls → `normalizeMenuLabel(label)` null → `invalid_name`, 0 calls → exactly one call `menu.*` with
// the normalised label and the argument's `centerId` unchanged (never the `wp_active_center` cookie or the admission's
// active center: the cookie names another center here). `expectedLabel` is passed exactly as rendered (not trimmed,
// not normalised). Bodies (API §1): add {idempotencyKey, centerId, kind, label}; rename {idempotencyKey, centerId,
// itemId, expectedLabel, label}; deactivate / reactivate {idempotencyKey, centerId, itemId}; reorder {idempotencyKey,
// centerId, kind, expectedItemIds, itemIds}.
// Cases: the shape refusals incl. the F-4 `active` / `expectedLabel` type cases; the shape-before-label order; the
// AC-B7 label table (invalid label → `invalid_name`, 0 calls); the `expectedLabel` pass-through and the exact bodies
// at the argument's `centerId` (UX-AC-B2, D-30); admission first (an admission error → `error`, 0 calls);
// `unauthorized` / `pin_change_required` → redirect `/console/access-changed`; every other refusal (incl. the web-local
// `last_active_item`, `menu_full`) returned to the dialog as is, no redirect; ok results; nothing logged.
// consoleAdmin, requireConsoleAccess and next/headers are mocked; `normalizeMenuLabel` is the real W1 function (not
// mocked); no network.
// Red before B7's code: the four actions are not exported yet, so every test fails on its guard
// "08-B <name> not built" (module namespace with a local type, the console-actions-adjust.test.ts pattern: a missing
// named export must not break `typecheck` or `next build`).
// Test data: fixture-style UUIDs and names "E2E …"; no phone, no real data.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ACTIVE = { id: '10000000-0000-4000-8000-00000000000a', name: 'E2E Center', slug: 'e2e-center' };
const OTHER = { id: '10000000-0000-4000-8000-00000000000b', name: 'E2E Center B', slug: 'e2e-center-b' };

const cookieGet = vi.fn((name: string) => (name === 'wp_active_center' ? { name, value: ACTIVE.id } : undefined));

vi.mock('next/navigation', () => ({
  redirect: vi.fn((url: string) => {
    throw Object.assign(new Error('NEXT_REDIRECT'), { digest: `NEXT_REDIRECT;replace;${url};307;` });
  }),
}));

vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({
    get: cookieGet,
    getAll: vi.fn(() => [{ name: 'wp_active_center', value: ACTIVE.id }]),
    has: vi.fn((name: string) => name === 'wp_active_center'),
    set: vi.fn(),
    delete: vi.fn(),
  })),
  headers: vi.fn(async () => new Headers()),
}));

vi.mock('@/lib/supabase-server', () => ({
  SUPABASE_URL: 'http://127.0.0.1:54321',
  SUPABASE_ANON_KEY: 'anon-key-for-tests',
  supabaseServer: vi.fn(),
  supabaseWithToken: vi.fn(),
  consoleAdmin: vi.fn(),
}));

vi.mock('@/lib/access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./access')>()),
  requireConsoleAccess: vi.fn(),
}));

import { redirect } from 'next/navigation';
import * as access from '@/lib/access';
import { ConsoleUnavailableError } from '@/lib/access';
import { consoleAdmin } from '@/lib/supabase-server';
import * as actionsModule from '../app/console/actions';

type Result = { ok: boolean } & Record<string, unknown>;
type Action = (input: never) => Promise<Result>;
type Name = 'addMenuItem' | 'renameMenuItem' | 'setMenuItemActive' | 'reorderMenuItems';
const actions = actionsModule as unknown as Partial<Record<Name, Action>>;

/** Plan B7 guard: the first assertion of every test. */
function guard(name: Name): Action {
  expect(typeof actions[name], `08-B ${name} not built`).toBe('function');
  return actions[name]!;
}

const KEY = '20000000-0000-4000-8000-0000000000b7';
const ITEM = '70000000-0000-4000-8000-0000000000a1';
const ids = (n: number, base = 0) =>
  Array.from({ length: n }, (_, i) => `70000000-0000-4000-8000-${(base + i + 1).toString(16).padStart(12, '0')}`);
const THREE = ids(3);
const SWAPPED = [THREE[1]!, THREE[0]!, THREE[2]!];

function admitAs(role: 'center_admin' | 'platform_admin') {
  vi.mocked(access.requireConsoleAccess).mockResolvedValue({
    userId: role === 'center_admin' ? '00000000-0000-4000-8000-000000000003' : '00000000-0000-4000-8000-000000000004',
    displayName: role === 'center_admin' ? 'E2E Admin' : 'E2E Platform Admin',
    role,
    centers: [ACTIVE, OTHER],
    activeCenter: ACTIVE,
    staleCenter: false,
  });
}

type In = Record<string, unknown>;
/** Valid input per action, for a center OTHER than the cookie's / admission's active center (D-30). */
const BASE: Record<Name, In> = {
  addMenuItem: { idempotencyKey: KEY, centerId: OTHER.id, kind: 'tea_flavor', label: 'E2E Mint' },
  renameMenuItem: { idempotencyKey: KEY, centerId: OTHER.id, itemId: ITEM, expectedLabel: 'E2E Mint', label: 'E2E Peach' },
  setMenuItemActive: { idempotencyKey: KEY, centerId: OTHER.id, itemId: ITEM, active: false },
  reorderMenuItems: { idempotencyKey: KEY, centerId: OTHER.id, kind: 'shake', expectedItemIds: THREE, itemIds: SWAPPED },
};
const input = (name: Name, o: In = {}) => ({ ...BASE[name], ...o }) as never;
const run = (name: Name, o: In = {}) => guard(name)(input(name, o));

/** Builds an input with one key removed (absent, not undefined). */
function without(name: Name, key: string): never {
  const copy: In = { ...BASE[name] };
  delete copy[key];
  return copy as never;
}

const calls = () => vi.mocked(consoleAdmin).mock.calls.map((c) => [c[0] as string, c[1] as Record<string, unknown>] as const);
/** The body console-admin received on its only call, which must be `action`. */
function forwarded(action: string): Record<string, unknown> {
  expect(calls().map((c) => c[0]), `exactly one console-admin call, action ${action}`).toEqual([action]);
  return calls()[0]![1];
}
async function refusedNoCall(p: Promise<Result>, code: 'invalid_request' | 'invalid_name') {
  await expect(p).resolves.toEqual({ ok: false, code });
  expect(vi.mocked(consoleAdmin), 'no console-admin call').not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  admitAs('center_admin');
  vi.mocked(consoleAdmin).mockResolvedValue({ ok: true, itemId: ITEM } as never);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const NAMES: Name[] = ['addMenuItem', 'renameMenuItem', 'setMenuItemActive', 'reorderMenuItems'];
const NOT_UUIDS: [string, unknown][] = [
  ['an empty string', ''],
  ['a non-UUID string', 'e2e-not-a-uuid'],
  ['a UUID with a trailing space', `${ITEM} `],
  ['a number', 7],
  ['null', null],
  ['an array holding a UUID', [ITEM]],
];

describe('F-4: every UUID field must be a UUID string → invalid_request, 0 calls', () => {
  for (const name of NAMES) {
    const fields = ['idempotencyKey', 'centerId', ...('itemId' in BASE[name] ? ['itemId'] : [])];
    for (const field of fields) {
      for (const [label, value] of NOT_UUIDS) {
        it(`${name}: ${field} = ${label}`, async () => {
          await refusedNoCall(run(name, { [field]: value }), 'invalid_request');
        });
      }
      it(`${name}: ${field} absent`, async () => {
        await refusedNoCall(guard(name)(without(name, field)), 'invalid_request');
      });
    }
  }
});

describe('F-4: kind must be one of MENU_ITEM_KINDS → invalid_request, 0 calls', () => {
  for (const name of ['addMenuItem', 'reorderMenuItems'] as const) {
    for (const [label, value] of [
      ['"tea"', 'tea'],
      ['"TEA_FLAVOR" (case differs)', 'TEA_FLAVOR'],
      ['" shake" (space)', ' shake'],
      ['"menu"', 'menu'],
      ['null', null],
      ['a number', 1],
      ['an array', ['shake']],
    ] as [string, unknown][]) {
      it(`${name}: kind = ${label}`, async () => {
        await refusedNoCall(run(name, { kind: value }), 'invalid_request');
      });
    }
    it(`${name}: kind absent`, async () => {
      await refusedNoCall(guard(name)(without(name, 'kind')), 'invalid_request');
    });
    for (const kind of ['tea_flavor', 'tea_temperature', 'shake']) {
      it(`${name}: kind = "${kind}" is accepted (one call)`, async () => {
        await run(name, { kind });
        expect(forwarded(name === 'addMenuItem' ? 'menu.add' : 'menu.reorder').kind).toBe(kind);
      });
    }
  }
});

describe('F-4: setMenuItemActive `active` must be a boolean → invalid_request, 0 calls', () => {
  for (const [label, value] of [
    ['the string "false"', 'false'],
    ['the string "true"', 'true'],
    ['0', 0],
    ['1', 1],
    ['null', null],
    ['an object', { active: true }],
  ] as [string, unknown][]) {
    it(`active = ${label}`, async () => {
      await refusedNoCall(run('setMenuItemActive', { active: value }), 'invalid_request');
    });
  }
  it('active absent', async () => {
    await refusedNoCall(guard('setMenuItemActive')(without('setMenuItemActive', 'active')), 'invalid_request');
  });
  it('active = false → exactly one call menu.deactivate with the exact body (no `active` key)', async () => {
    await run('setMenuItemActive', { active: false });
    expect(forwarded('menu.deactivate')).toEqual({ idempotencyKey: KEY, centerId: OTHER.id, itemId: ITEM });
  });
  it('active = true → exactly one call menu.reactivate with the exact body (no `active` key)', async () => {
    await run('setMenuItemActive', { active: true });
    expect(forwarded('menu.reactivate')).toEqual({ idempotencyKey: KEY, centerId: OTHER.id, itemId: ITEM });
  });
});

describe('F-4: label and expectedLabel must be strings → invalid_request (not invalid_name), 0 calls', () => {
  const NOT_STRINGS: [string, unknown][] = [
    ['null', null],
    ['a number', 5],
    ['an array', ['E2E Mint']],
    ['an object', { label: 'E2E Mint' }],
    ['a boolean', true],
  ];
  for (const [label, value] of NOT_STRINGS) {
    it(`addMenuItem: label = ${label}`, async () => {
      await refusedNoCall(run('addMenuItem', { label: value }), 'invalid_request');
    });
    it(`renameMenuItem: label = ${label}`, async () => {
      await refusedNoCall(run('renameMenuItem', { label: value }), 'invalid_request');
    });
    it(`renameMenuItem: expectedLabel = ${label}`, async () => {
      await refusedNoCall(run('renameMenuItem', { expectedLabel: value }), 'invalid_request');
    });
  }
  it('addMenuItem: label absent', async () => {
    await refusedNoCall(guard('addMenuItem')(without('addMenuItem', 'label')), 'invalid_request');
  });
  it('renameMenuItem: label absent', async () => {
    await refusedNoCall(guard('renameMenuItem')(without('renameMenuItem', 'label')), 'invalid_request');
  });
  it('renameMenuItem: expectedLabel absent', async () => {
    await refusedNoCall(guard('renameMenuItem')(without('renameMenuItem', 'expectedLabel')), 'invalid_request');
  });
});

describe('F-4: expectedItemIds / itemIds: arrays of 1–50 UUIDs, unique case-insensitively → else invalid_request, 0 calls', () => {
  const BAD: [string, unknown][] = [
    ['not an array (a UUID string)', THREE[0]],
    ['null', null],
    ['an object', { 0: THREE[0] }],
    ['empty', []],
    ['51 entries', ids(51)],
    ['a duplicate', [THREE[0], THREE[1], THREE[0]]],
    ['a duplicate in another case', [THREE[0], THREE[1], THREE[0]!.toUpperCase()]],
    ['a null element', [THREE[0], null, THREE[2]]],
    ['a non-UUID element', [THREE[0], 'e2e-not-a-uuid', THREE[2]]],
    ['a number element', [THREE[0], 7, THREE[2]]],
    ['a nested array', [[THREE[0]], [THREE[1]]]],
  ];
  for (const field of ['expectedItemIds', 'itemIds']) {
    for (const [label, value] of BAD) {
      it(`${field}: ${label}`, async () => {
        await refusedNoCall(run('reorderMenuItems', { [field]: value }), 'invalid_request');
      });
    }
    it(`${field}: absent`, async () => {
      await refusedNoCall(guard('reorderMenuItems')(without('reorderMenuItems', field)), 'invalid_request');
    });
  }
  it('1 entry and 50 entries are accepted, arrays forwarded unchanged and in order', async () => {
    const fifty = ids(50, 100);
    const reversed = [...fifty].reverse();
    await run('reorderMenuItems', { expectedItemIds: fifty, itemIds: reversed });
    expect(forwarded('menu.reorder')).toEqual({
      idempotencyKey: KEY, centerId: OTHER.id, kind: 'shake', expectedItemIds: fifty, itemIds: reversed,
    });
    vi.mocked(consoleAdmin).mockClear();
    await run('reorderMenuItems', { expectedItemIds: [THREE[0]], itemIds: [THREE[0]] });
    expect(forwarded('menu.reorder')).toMatchObject({ expectedItemIds: [THREE[0]], itemIds: [THREE[0]] });
  });
});

describe('check order: shape before label (B7 interface)', () => {
  it('addMenuItem: a bad centerId with an over-long label → invalid_request, not invalid_name', async () => {
    await refusedNoCall(run('addMenuItem', { centerId: 'e2e-not-a-uuid', label: 'x'.repeat(41) }), 'invalid_request');
  });
  it('renameMenuItem: a non-string expectedLabel with a blank label → invalid_request, not invalid_name', async () => {
    await refusedNoCall(run('renameMenuItem', { expectedLabel: null, label: '   ' }), 'invalid_request');
  });
  it('addMenuItem: valid shape, label of 41 code points → invalid_name, 0 calls', async () => {
    await refusedNoCall(run('addMenuItem', { label: 'x'.repeat(41) }), 'invalid_name');
  });
  it('renameMenuItem: valid shape, blank label → invalid_name, 0 calls', async () => {
    await refusedNoCall(run('renameMenuItem', { label: ' 　 ' }), 'invalid_name');
  });
});

describe('F-4: expectedLabel is passed exactly as rendered; label is normalised (D-30 centerId from the argument)', () => {
  for (const role of ['center_admin', 'platform_admin'] as const) {
    it(`renameMenuItem forwards expectedLabel untouched and the trimmed label, at the argument's centerId (${role})`, async () => {
      admitAs(role);
      await run('renameMenuItem', { expectedLabel: '  E2E Mint　', label: '  E2E Peach  ' });
      expect(forwarded('menu.rename')).toEqual({
        idempotencyKey: KEY,
        centerId: OTHER.id,
        itemId: ITEM,
        expectedLabel: '  E2E Mint　',
        label: 'E2E Peach',
      });
    });
  }
  it('renameMenuItem: an empty expectedLabel string is a string (forwarded as "")', async () => {
    await run('renameMenuItem', { expectedLabel: '' });
    expect(forwarded('menu.rename').expectedLabel).toBe('');
  });
  it('addMenuItem forwards the exact body with the trimmed label at the argument\'s centerId, never the cookie', async () => {
    await run('addMenuItem', { label: '  E2E Mint ' });
    expect(forwarded('menu.add')).toEqual({ idempotencyKey: KEY, centerId: OTHER.id, kind: 'tea_flavor', label: 'E2E Mint' });
  });
});

describe('AC-B7: an invalid label → invalid_name, 0 calls (normalizeMenuLabel, the real W1 function)', () => {
  const BAD_LABELS: [string, string][] = [
    ['empty', ''],
    ['three spaces', '   '],
    ['only U+3000 and U+FEFF', '\u3000\uFEFF'],
    ['41 characters', 'x'.repeat(41)],
    ['41 emoji', '\u{1F600}'.repeat(41)],
    ['a tab inside', 'E2E\tMint'],
    ['a newline inside', 'E2E\nMint'],
    ['an unspaced +91 mobile (fixture range)', 'E2E +919000000999'],
    ['a bcrypt prefix', '$2a$ E2E'],
  ];
  for (const name of ['addMenuItem', 'renameMenuItem'] as const) {
    for (const [label, value] of BAD_LABELS) {
      it(`${name}: label ${label} → invalid_name`, async () => {
        await refusedNoCall(run(name, { label: value }), 'invalid_name');
      });
    }
    it(`${name}: 40 emoji (40 code points) are accepted and sent unchanged`, async () => {
      const forty = '\u{1F600}'.repeat(40);
      await run(name, { label: forty });
      expect(forwarded(name === 'addMenuItem' ? 'menu.add' : 'menu.rename').label).toBe(forty);
    });
    it(`${name}: the label is trimmed with the JS trim set (U+3000, tab) before it is sent`, async () => {
      await run(name, { label: '\t E2E Mint\u3000' });
      expect(forwarded(name === 'addMenuItem' ? 'menu.add' : 'menu.rename').label).toBe('E2E Mint');
    });
  }
  it('renameMenuItem: expectedLabel is never checked as a label (a 41-char or phone-shaped expectedLabel is sent as is)', async () => {
    const odd = `${'x'.repeat(41)} E2E +919000000999`;
    await run('renameMenuItem', { expectedLabel: odd });
    expect(forwarded('menu.rename').expectedLabel).toBe(odd);
  });
});

describe('UX-AC-B2 / D-30: every action sends the argument\'s centerId, never the cookie or the active center', () => {
  for (const name of NAMES) {
    for (const role of ['center_admin', 'platform_admin'] as const) {
      it(`${name} (${role}): centerId = the argument (E2E Center B), while wp_active_center and the admission name E2E Center`, async () => {
        admitAs(role);
        await run(name);
        const body = calls()[0]![1];
        expect(calls()).toHaveLength(1);
        expect(body.centerId).toBe(OTHER.id);
        expect(body.centerId).not.toBe(ACTIVE.id);
      });
    }
    it(`${name}: an upper-case UUID centerId is forwarded exactly as given`, async () => {
      const upper = OTHER.id.toUpperCase();
      await run(name, { centerId: upper });
      expect(calls()[0]![1].centerId).toBe(upper);
    });
  }
  it('reorderMenuItems: exact body (no label, no other key)', async () => {
    await run('reorderMenuItems');
    expect(forwarded('menu.reorder')).toEqual({
      idempotencyKey: KEY, centerId: OTHER.id, kind: 'shake', expectedItemIds: THREE, itemIds: SWAPPED,
    });
  });
  it('an extra input key is not forwarded', async () => {
    await run('addMenuItem', { code: 'e2e-code', sortOrder: 7, active: true });
    expect(forwarded('menu.add')).toEqual({ idempotencyKey: KEY, centerId: OTHER.id, kind: 'tea_flavor', label: 'E2E Mint' });
  });
});

describe('admission first', () => {
  for (const name of NAMES) {
    it(`${name}: requireConsoleAccess runs once, before console-admin`, async () => {
      await run(name);
      expect(access.requireConsoleAccess).toHaveBeenCalledTimes(1);
      expect(calls()).toHaveLength(1);
      expect(vi.mocked(access.requireConsoleAccess).mock.invocationCallOrder[0]!).toBeLessThan(
        vi.mocked(consoleAdmin).mock.invocationCallOrder[0]!,
      );
    });
    it(`${name}: admission error (A-30) → error before any input check, 0 calls`, async () => {
      vi.mocked(access.requireConsoleAccess).mockRejectedValue(new ConsoleUnavailableError());
      await expect(run(name, { idempotencyKey: 'e2e-not-a-uuid', label: '' })).resolves.toEqual({ ok: false, code: 'error' });
      expect(consoleAdmin).not.toHaveBeenCalled();
    });
  }
});

describe('server answers', () => {
  const ACCESS_CHANGED = '/console/access-changed';
  for (const name of NAMES) {
    for (const code of ['unauthorized', 'pin_change_required'] as const) {
      it(`${name}: ${code} → redirect ${ACCESS_CHANGED}`, async () => {
        vi.mocked(consoleAdmin).mockResolvedValue({ ok: false, code } as never);
        await expect(run(name)).rejects.toMatchObject({ digest: expect.stringContaining(`;${ACCESS_CHANGED};`) });
        expect(redirect).toHaveBeenCalledTimes(1);
        expect(redirect).toHaveBeenCalledWith(ACCESS_CHANGED);
      });
    }
  }

  const PASSED: Record<Name, string[]> = {
    addMenuItem: ['forbidden', 'center_inactive', 'not_found', 'name_taken', 'invalid_name', 'menu_full', 'invalid_request', 'rate_limited', 'idempotency_conflict', 'error'],
    renameMenuItem: ['forbidden', 'center_inactive', 'not_found', 'name_taken', 'invalid_name', 'no_change', 'state_changed', 'invalid_request', 'rate_limited', 'idempotency_conflict', 'error'],
    setMenuItemActive: ['forbidden', 'center_inactive', 'not_found', 'no_change', 'last_active_item', 'invalid_request', 'rate_limited', 'idempotency_conflict', 'error'],
    reorderMenuItems: ['forbidden', 'center_inactive', 'not_found', 'no_change', 'state_changed', 'invalid_request', 'rate_limited', 'idempotency_conflict', 'error'],
  };
  for (const name of NAMES) {
    for (const code of PASSED[name]) {
      it(`${name}: ${code} → returned to the dialog as is, no redirect, one call`, async () => {
        vi.mocked(consoleAdmin).mockResolvedValue({ ok: false, code } as never);
        const r = await run(name, name === 'setMenuItemActive' && code === 'last_active_item' ? { active: false } : {});
        expect(r).toMatchObject({ ok: false, code });
        expect(redirect).not.toHaveBeenCalled();
        expect(calls()).toHaveLength(1);
      });
    }
  }

  it('addMenuItem ok → {ok: true, itemId}', async () => {
    vi.mocked(consoleAdmin).mockResolvedValue({
      ok: true, itemId: ITEM, kind: 'tea_flavor', code: 'e2e-mint', label: 'E2E Mint', sortOrder: 3, isActive: true,
    } as never);
    await expect(run('addMenuItem')).resolves.toMatchObject({ ok: true, itemId: ITEM });
    expect(redirect).not.toHaveBeenCalled();
  });
  for (const name of ['renameMenuItem', 'setMenuItemActive', 'reorderMenuItems'] as const) {
    it(`${name} ok → {ok: true}`, async () => {
      vi.mocked(consoleAdmin).mockResolvedValue({ ok: true } as never);
      await expect(run(name)).resolves.toMatchObject({ ok: true });
      expect(redirect).not.toHaveBeenCalled();
    });
  }
});

describe('nothing logged (labels are menu text; the actions never log input)', () => {
  it('no console output on success, shape refusal, label refusal, server refusal or redirect, for every action', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug', 'trace'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => undefined),
    );
    for (const name of NAMES) {
      vi.mocked(consoleAdmin).mockResolvedValue({ ok: true, itemId: ITEM } as never);
      await run(name);
      await run(name, { centerId: 'e2e-not-a-uuid' });
      if (name === 'addMenuItem' || name === 'renameMenuItem') await run(name, { label: 'E2E +919000000999' });
      vi.mocked(consoleAdmin).mockResolvedValue({ ok: false, code: 'state_changed' } as never);
      await run(name);
      vi.mocked(consoleAdmin).mockResolvedValue({ ok: false, code: 'unauthorized' } as never);
      await run(name).catch(() => undefined);
    }
    for (const s of spies) expect(s).not.toHaveBeenCalled();
  });
});

// 10 S8 (W-CONSOLE; spec AC-19 vt half, D-68, D-30). `actions.ts` is not edited (architect A-4): `isMenuKind` reads
// `MENU_ITEM_KINDS`, so once `@wp/domain` lists 'shake_ice' the add and reorder actions forward it to `console-admin`
// unchanged, at the argument's center. Spelling variants stay refused before any call. Red before S8: 'shake_ice' is
// not in MENU_ITEM_KINDS → `{ok:false, code:'invalid_request'}`, 0 calls.
describe('10 S8: kind "shake_ice" is forwarded by addMenuItem and reorderMenuItems (AC-19)', () => {
  it('addMenuItem: kind "shake_ice" → exactly one menu.add with the exact body at the argument\'s centerId', async () => {
    await expect(run('addMenuItem', { kind: 'shake_ice', label: 'With ice' })).resolves.toMatchObject({ ok: true });
    expect(forwarded('menu.add')).toEqual({ idempotencyKey: KEY, centerId: OTHER.id, kind: 'shake_ice', label: 'With ice' });
  });
  it('reorderMenuItems: kind "shake_ice" → exactly one menu.reorder with the exact body', async () => {
    const two = ids(2, 40);
    await expect(run('reorderMenuItems', { kind: 'shake_ice', expectedItemIds: two, itemIds: [two[1]!, two[0]!] })).resolves.toMatchObject({ ok: true });
    expect(forwarded('menu.reorder')).toEqual({
      idempotencyKey: KEY,
      centerId: OTHER.id,
      kind: 'shake_ice',
      expectedItemIds: two,
      itemIds: [two[1]!, two[0]!],
    });
  });
  it('the last ice item: setMenuItemActive(false) → one menu.deactivate (the action adds no last-active check)', async () => {
    await expect(run('setMenuItemActive', { active: false })).resolves.toMatchObject({ ok: true });
    expect(forwarded('menu.deactivate')).toEqual({ idempotencyKey: KEY, centerId: OTHER.id, itemId: ITEM });
  });
  for (const name of ['addMenuItem', 'reorderMenuItems'] as const) {
    for (const value of ['SHAKE_ICE', 'Shake_ice', ' shake_ice', 'shake_ice ', 'shake-ice', 'shakeice', 'ice']) {
      it(`${name}: kind ${JSON.stringify(value)} → invalid_request, 0 calls`, async () => {
        await refusedNoCall(run(name, { kind: value }), 'invalid_request');
      });
    }
  }
});
