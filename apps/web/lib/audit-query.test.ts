// 07-A A8 (batch WA): audit log query building (plan A8 interfaces; spec API "Audit read", UX §2a, §2e; AC-13 vt half,
// UX-AC-18/19/20/21 unit halves, A-4 (a): no all-centers scope).
//
// Cursor URL contract (tester, A8; the page builds its paging links the same way): `before=<occurred_at>_<id>` for
// "Older entries →" (cursor = last shown row) and `after=<occurred_at>_<id>` for "← Newer entries" (cursor = first
// shown row). `<occurred_at>` is the full microsecond ISO string as PostgREST returns it (kept verbatim, never
// re-formatted through Date); `<id>` is the bigint `audit_events.id` in canonical decimal (digits only, no sign or
// leading zero, 1 ≤ id ≤ 9223372036854775807; A8/A9 fix 12 Dec, was "a UUID" by mistake). Anything else, or both
// params at once, → no cursor (first page).
// Read filters are PostgREST pairs `[column, '<op>.<value>']`; orders are PostgREST `order` strings.
//
// Loading (06 W1 rule): non-literal specifier + local type; each test fails alone with the missing-module error until
// the builder's pass.
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({ get: vi.fn(), getAll: vi.fn(() => []), has: vi.fn(() => false), set: vi.fn(), delete: vi.fn() })),
  headers: vi.fn(async () => new Headers()),
}));

type AuditCategory = 'credit' | 'member' | 'role' | 'visit' | 'center';
type AuditViewer = { role: 'platform_admin' | 'center_admin'; activeCenter: { id: string; name: string; timezone: string } | null };
type Cursor = { dir: 'older' | 'newer'; ts: string; id: string };
type AuditQuery = {
  scope: { kind: 'center'; centerId: string; timezone: string } | { kind: 'platform' };
  category: AuditCategory | null;
  from: string | null;
  to: string | null;
  cursor: Cursor | null;
  error: 'to_before_from' | null;
};
type Row = { id: string; occurred_at: string; [k: string]: unknown };
type Read = { filters: Array<[string, string]>; order: string; limit: 51 };
type PageLink = { ts: string; id: string } | null;
type QueryModule = {
  parseAuditParams(params: Record<string, string | string[] | undefined>, viewer: AuditViewer): AuditQuery;
  dayBoundsUtc(day: string, timezone: string): { start: string; end: string };
  auditReads(q: AuditQuery): Read[];
  mergeAuditPage(q: AuditQuery, results: Row[][]): { rows: Row[]; older: PageLink; newer: PageLink };
  loadAuditPage(
    supabase: unknown,
    q: AuditQuery,
  ): Promise<{ ok: true; rows: Row[]; older: PageLink; newer: PageLink } | { ok: false }>;
};
const QUERY_MODULE: string = '@/lib/audit-query';
async function load(): Promise<QueryModule> {
  return (await import(/* @vite-ignore */ QUERY_MODULE)) as QueryModule;
}

const CENTER_ID = '0c000000-0000-4000-8000-0000000000c1';
const KOLKATA = 'Asia/Kolkata';
const PAGO = 'Pacific/Pago_Pago'; // UTC−11, no DST
const CA: AuditViewer = { role: 'center_admin', activeCenter: { id: CENTER_ID, name: 'E2E Center', timezone: KOLKATA } };
const PA: AuditViewer = { role: 'platform_admin', activeCenter: { id: CENTER_ID, name: 'E2E Center', timezone: KOLKATA } };
const PA_NO_CENTER: AuditViewer = { role: 'platform_admin', activeCenter: null };
const CENTER_SCOPE = { kind: 'center', centerId: CENTER_ID, timezone: KOLKATA } as const;

const TS = '2026-12-12T04:45:00.123456+00:00';
const ID = '4217';
const UUID_ID = '0a000000-0000-4000-8000-0000000000a1';

// A12b (owner ruling 13 Dec 14:03, reviewer #3; spec ec54e2d API "Audit read"): the id is read as text
// (`id:id::text`), so the bigint never passes through a JS number. Was 'id' (A8).
const SELECT_COLUMNS = [
  'id:id::text', 'occurred_at', 'center_name', 'center_timezone', 'category', 'action', 'actor_role', 'actor_name', 'object_type',
  'reason', 'before', 'after', 'subject_membership_id', 'subject_name', 'token_no',
  // 07-B B8, ruled #9 (owner 15 Dec 14:56; spec-07b §9, UX §B8.1): + 'visit_kind' (D-56 amended, D-65).
  'visit_kind',
];

function at<T>(a: readonly T[], i: number): T {
  const v = a[i];
  if (v === undefined) throw new Error(`no element ${i}`);
  return v;
}
function q(partial: Partial<AuditQuery>): AuditQuery {
  return { scope: CENTER_SCOPE, category: null, from: null, to: null, cursor: null, error: null, ...partial };
}
function sorted(filters: Array<[string, string]>): string[] {
  return filters.map(([c, v]) => `${c}=${v}`).sort();
}
function ms(iso: string): number {
  const t = Date.parse(iso);
  expect(Number.isNaN(t), `not a timestamp: ${iso}`).toBe(false);
  return t;
}

describe('parseAuditParams: scope (UX §2a, A-4 (a), UX-AC-18/21 unit half)', () => {
  it('CA, no params → active center, no filters, first page', async () => {
    const { parseAuditParams } = await load();
    expect(parseAuditParams({}, CA)).toEqual({
      scope: CENTER_SCOPE,
      category: null,
      from: null,
      to: null,
      cursor: null,
      error: null,
    });
  });

  it('CA: any scope param is ignored (platform, all, junk, array)', async () => {
    const { parseAuditParams } = await load();
    for (const scope of ['platform', 'all', 'center', CENTER_ID, '', ['platform', 'all']]) {
      expect(parseAuditParams({ scope }, CA).scope, JSON.stringify(scope)).toEqual(CENTER_SCOPE);
    }
  });

  it('PA: scope=platform → platform; anything else (incl. all) → active center', async () => {
    const { parseAuditParams } = await load();
    expect(parseAuditParams({ scope: 'platform' }, PA).scope).toEqual({ kind: 'platform' });
    for (const scope of [undefined, 'all', 'center', 'bogus', '', '0d000000-0000-4000-8000-0000000000d1']) {
      expect(parseAuditParams({ scope }, PA).scope, String(scope)).toEqual(CENTER_SCOPE);
    }
  });

  it('PA without an active center → platform, whatever the param', async () => {
    const { parseAuditParams } = await load();
    for (const scope of [undefined, 'platform', 'all', 'center']) {
      expect(parseAuditParams({ scope }, PA_NO_CENTER).scope, String(scope)).toEqual({ kind: 'platform' });
    }
  });

  it('the scope timezone is the active center timezone (e.g. UTC−11)', async () => {
    const { parseAuditParams } = await load();
    const viewer: AuditViewer = { role: 'center_admin', activeCenter: { id: CENTER_ID, name: 'E2E Tmp', timezone: PAGO } };
    expect(parseAuditParams({}, viewer).scope).toEqual({ kind: 'center', centerId: CENTER_ID, timezone: PAGO });
  });
});

describe('parseAuditParams: category and dates (untrusted; bad value → default)', () => {
  it('each known category is kept', async () => {
    const { parseAuditParams } = await load();
    for (const category of ['credit', 'member', 'role', 'visit', 'center'] as const) {
      expect(parseAuditParams({ category }, CA).category).toBe(category);
    }
  });

  it('unknown, empty or odd categories → null', async () => {
    const { parseAuditParams } = await load();
    for (const category of ['bogus', '', 'Credit', 'credit ', 'account', 'order', 'platform', "credit' or 1=1", 'all']) {
      expect(parseAuditParams({ category }, CA).category, category).toBeNull();
    }
  });

  it('an array value never throws and yields a known category or null', async () => {
    const { parseAuditParams } = await load();
    const got = parseAuditParams({ category: ['credit', 'member'], from: ['2026-12-01', 'x'] }, CA);
    expect([null, 'credit']).toContain(got.category);
    expect([null, '2026-12-01']).toContain(got.from);
  });

  it('valid YYYY-MM-DD dates are kept', async () => {
    const { parseAuditParams } = await load();
    const got = parseAuditParams({ from: '2026-12-01', to: '2026-12-12' }, CA);
    expect(got.from).toBe('2026-12-01');
    expect(got.to).toBe('2026-12-12');
    expect(got.error).toBeNull();
  });

  it('malformed or impossible dates → null, no error', async () => {
    const { parseAuditParams } = await load();
    for (const d of ['2026-13-01', '2026-02-30', '2026-12-1', 'yesterday', '12/12/2026', '2026-12-12T00:00:00Z', '', '2026-12-12;drop']) {
      const got = parseAuditParams({ from: d, to: d }, CA);
      expect(got.from, d).toBeNull();
      expect(got.to, d).toBeNull();
      expect(got.error, d).toBeNull();
    }
  });

  it('To before From → error to_before_from; equal dates are fine', async () => {
    const { parseAuditParams } = await load();
    expect(parseAuditParams({ from: '2026-12-10', to: '2026-12-01' }, CA).error).toBe('to_before_from');
    expect(parseAuditParams({ from: '2026-12-10', to: '2026-12-10' }, CA).error).toBeNull();
  });
});

describe('parseAuditParams: cursor (full µs ISO + id, verbatim)', () => {
  it('before=<ts>_<id> → older cursor, ts kept to the microsecond', async () => {
    const { parseAuditParams } = await load();
    expect(parseAuditParams({ before: `${TS}_${ID}` }, CA).cursor).toEqual({ dir: 'older', ts: TS, id: ID });
  });

  it('after=<ts>_<id> → newer cursor', async () => {
    const { parseAuditParams } = await load();
    expect(parseAuditParams({ after: `${TS}_${ID}` }, CA).cursor).toEqual({ dir: 'newer', ts: TS, id: ID });
  });

  it('largest bigint id is accepted verbatim', async () => {
    const { parseAuditParams } = await load();
    const max = '9223372036854775807';
    expect(parseAuditParams({ before: `${TS}_${max}` }, CA).cursor).toEqual({ dir: 'older', ts: TS, id: max });
  });

  it('bad cursors → first page (null), never an error', async () => {
    const { parseAuditParams } = await load();
    const bad: Array<Record<string, string>> = [
      { before: TS },
      { before: ID },
      { before: `yesterday_${ID}` },
      { before: `${TS}_not-a-number` },
      { before: `${TS}_${UUID_ID}` },
      { before: `${TS}_12a` },
      { before: `${TS}_-5` },
      { before: `${TS}_+5` },
      { before: `${TS}_1.5` },
      { before: `${TS}_0x10` },
      { before: `${TS}_007` },
      { before: `${TS}_0` },
      { before: `${TS}_9223372036854775808` },
      { before: `${TS}_ 12` },
      { before: `${TS},id.gt.0_${ID}` },
      { before: `${TS}_${ID}_extra` },
      { before: '' },
      { before: `${TS}_${ID}`, after: `${TS}_${ID}` },
    ];
    for (const params of bad) {
      const got = parseAuditParams(params, CA);
      expect(got.cursor, JSON.stringify(params)).toBeNull();
      expect(got.error, JSON.stringify(params)).toBeNull();
    }
  });
});

describe('dayBoundsUtc (center-local service dates)', () => {
  it('Asia/Kolkata: 12 Dec starts 11 Dec 18:30 UTC and ends (exclusive) 12 Dec 18:30 UTC', async () => {
    const { dayBoundsUtc } = await load();
    const b = dayBoundsUtc('2026-12-12', KOLKATA);
    expect(ms(b.start)).toBe(Date.UTC(2026, 11, 11, 18, 30));
    expect(ms(b.end)).toBe(Date.UTC(2026, 11, 12, 18, 30));
    for (const v of [b.start, b.end]) expect(v, v).toMatch(/(Z|[+-]\d\d:\d\d)$/);
  });

  it('UTC−11 (Pacific/Pago_Pago): 12 Dec starts 12 Dec 11:00 UTC and ends 13 Dec 11:00 UTC', async () => {
    const { dayBoundsUtc } = await load();
    const b = dayBoundsUtc('2026-12-12', PAGO);
    expect(ms(b.start)).toBe(Date.UTC(2026, 11, 12, 11, 0));
    expect(ms(b.end)).toBe(Date.UTC(2026, 11, 13, 11, 0));
  });

  it('month and year boundaries', async () => {
    const { dayBoundsUtc } = await load();
    const b = dayBoundsUtc('2026-12-31', KOLKATA);
    expect(ms(b.start)).toBe(Date.UTC(2026, 11, 30, 18, 30));
    expect(ms(b.end)).toBe(Date.UTC(2026, 11, 31, 18, 30));
    const p = dayBoundsUtc('2026-12-31', PAGO);
    expect(ms(p.end)).toBe(Date.UTC(2027, 0, 1, 11, 0));
  });
});

describe('auditReads: exactly the spec "Audit read" forms (AC-13 vt half)', () => {
  it('first page, center scope, no filters → one read, newest first, limit 51', async () => {
    const { auditReads } = await load();
    const reads = auditReads(q({}));
    expect(reads).toHaveLength(1);
    expect(sorted(at(reads, 0).filters)).toEqual([`center_id=eq.${CENTER_ID}`]);
    expect(at(reads, 0).order).toBe('occurred_at.desc,id.desc');
    expect(at(reads, 0).limit).toBe(51);
  });

  it('platform scope → center_id is null; never an all-centers read', async () => {
    const { auditReads } = await load();
    const reads = auditReads(q({ scope: { kind: 'platform' } }));
    expect(reads).toHaveLength(1);
    expect(sorted(at(reads, 0).filters)).toEqual(['center_id=is.null']);
  });

  it('category + From/To → category eq and the center-local day bounds (gte From start, lt To end)', async () => {
    const { auditReads, dayBoundsUtc } = await load();
    const reads = auditReads(q({ category: 'credit', from: '2026-12-01', to: '2026-12-12' }));
    expect(reads).toHaveLength(1);
    expect(sorted(at(reads, 0).filters)).toEqual(
      sorted([
        ['center_id', `eq.${CENTER_ID}`],
        ['category', 'eq.credit'],
        ['occurred_at', `gte.${dayBoundsUtc('2026-12-01', KOLKATA).start}`],
        ['occurred_at', `lt.${dayBoundsUtc('2026-12-12', KOLKATA).end}`],
      ]),
    );
  });

  it('date bounds use the center timezone (UTC−11) and Asia/Kolkata in platform scope', async () => {
    const { auditReads, dayBoundsUtc } = await load();
    const pago = auditReads(q({ scope: { kind: 'center', centerId: CENTER_ID, timezone: PAGO }, from: '2026-12-12' }));
    expect(sorted(at(pago, 0).filters)).toEqual(
      sorted([['center_id', `eq.${CENTER_ID}`], ['occurred_at', `gte.${dayBoundsUtc('2026-12-12', PAGO).start}`]]),
    );
    const platform = auditReads(q({ scope: { kind: 'platform' }, to: '2026-12-12' }));
    expect(sorted(at(platform, 0).filters)).toEqual(
      sorted([['center_id', 'is.null'], ['occurred_at', `lt.${dayBoundsUtc('2026-12-12', KOLKATA).end}`]]),
    );
  });

  it('older cursor → two reads: ties (eq ts, id lt, id.desc) then older (lt ts, occurred_at.desc,id.desc), same filters', async () => {
    const { auditReads } = await load();
    const reads = auditReads(q({ category: 'visit', cursor: { dir: 'older', ts: TS, id: ID } }));
    expect(reads).toHaveLength(2);
    expect(sorted(at(reads, 0).filters)).toEqual(
      sorted([['center_id', `eq.${CENTER_ID}`], ['category', 'eq.visit'], ['occurred_at', `eq.${TS}`], ['id', `lt.${ID}`]]),
    );
    expect(at(reads, 0).order).toBe('id.desc');
    expect(sorted(at(reads, 1).filters)).toEqual(
      sorted([['center_id', `eq.${CENTER_ID}`], ['category', 'eq.visit'], ['occurred_at', `lt.${TS}`]]),
    );
    expect(at(reads, 1).order).toBe('occurred_at.desc,id.desc');
    expect(reads.map((r) => r.limit)).toEqual([51, 51]);
  });

  it('newer cursor → two reads: ties (eq ts, id gt, id.asc) then newer (gt ts, occurred_at.asc,id.asc)', async () => {
    const { auditReads } = await load();
    const reads = auditReads(q({ scope: { kind: 'platform' }, cursor: { dir: 'newer', ts: TS, id: ID } }));
    expect(reads).toHaveLength(2);
    expect(sorted(at(reads, 0).filters)).toEqual(sorted([['center_id', 'is.null'], ['occurred_at', `eq.${TS}`], ['id', `gt.${ID}`]]));
    expect(at(reads, 0).order).toBe('id.asc');
    expect(sorted(at(reads, 1).filters)).toEqual(sorted([['center_id', 'is.null'], ['occurred_at', `gt.${TS}`]]));
    expect(at(reads, 1).order).toBe('occurred_at.asc,id.asc');
  });

  it('the cursor ts goes into the filter verbatim (microseconds kept)', async () => {
    const { auditReads } = await load();
    const all = auditReads(q({ cursor: { dir: 'older', ts: TS, id: ID } })).flatMap((r) => r.filters.map(([, v]) => v));
    expect(all).toContain(`eq.${TS}`);
    expect(all).toContain(`lt.${TS}`);
  });
});

// Rows: id n is the bigint audit id n (decimal string), so "id desc" = n desc.
function rid(n: number): string {
  return String(n);
}
function row(n: number, ts: string): Row {
  return { id: rid(n), occurred_at: ts };
}
const T_TIE = '2026-12-12T04:45:00.000001+00:00';
function tsAt(minute: number): string {
  return `2026-12-12T03:${String(minute).padStart(2, '0')}:00.5+00:00`;
}

describe('mergeAuditPage (keyset; ties then older; newer reversed; keep 50; the 51st decides the link)', () => {
  it('first page with 51 rows → 50 shown, older = last shown, newer = null', async () => {
    const { mergeAuditPage } = await load();
    const rows = Array.from({ length: 51 }, (_, i) => row(100 - i, T_TIE));
    const page = mergeAuditPage(q({}), [rows]);
    expect(page.rows.map((r) => r.id)).toEqual(rows.slice(0, 50).map((r) => r.id));
    expect(page.older).toEqual({ ts: T_TIE, id: rid(51) });
    expect(page.newer).toBeNull();
  });

  it('first page with ≤ 50 rows → no links', async () => {
    const { mergeAuditPage } = await load();
    const rows = Array.from({ length: 50 }, (_, i) => row(100 - i, T_TIE));
    const page = mergeAuditPage(q({}), [rows]);
    expect(page.rows).toHaveLength(50);
    expect(page.older).toBeNull();
    expect(page.newer).toBeNull();
  });

  it('older page across a tie: ties first, then older rows; 51st → older link; newer = first shown', async () => {
    const { mergeAuditPage } = await load();
    // Cursor = (T_TIE, id 60). Ties below it: ids 59…40 (20 rows). Older: 31 rows at earlier minutes.
    const ties = Array.from({ length: 20 }, (_, i) => row(59 - i, T_TIE));
    const older = Array.from({ length: 31 }, (_, i) => row(500 + i, tsAt(40 - i)));
    const page = mergeAuditPage(q({ cursor: { dir: 'older', ts: T_TIE, id: rid(60) } }), [ties, older]);
    const expected = [...ties, ...older].slice(0, 50);
    expect(page.rows.map((r) => r.id)).toEqual(expected.map((r) => r.id));
    expect(page.older).toEqual({ ts: at(expected, 49).occurred_at, id: at(expected, 49).id });
    expect(page.newer).toEqual({ ts: T_TIE, id: rid(59) });
  });

  it('older page, all ties (≥ 51 rows on one timestamp) → 50 ties, older link at the 50th', async () => {
    const { mergeAuditPage } = await load();
    const ties = Array.from({ length: 51 }, (_, i) => row(200 - i, T_TIE));
    const page = mergeAuditPage(q({ cursor: { dir: 'older', ts: T_TIE, id: rid(201) } }), [ties, []]);
    expect(page.rows.map((r) => r.id)).toEqual(ties.slice(0, 50).map((r) => r.id));
    expect(page.older).toEqual({ ts: T_TIE, id: rid(151) });
  });

  it('last older page (< 51 rows) → no older link', async () => {
    const { mergeAuditPage } = await load();
    const ties = [row(9, T_TIE), row(8, T_TIE)];
    const older = [row(3, tsAt(1))];
    const page = mergeAuditPage(q({ cursor: { dir: 'older', ts: T_TIE, id: rid(10) } }), [ties, older]);
    expect(page.rows.map((r) => r.id)).toEqual([rid(9), rid(8), rid(3)]);
    expect(page.older).toBeNull();
  });

  it('past the last page (stale cursor) → no rows, no older link', async () => {
    const { mergeAuditPage } = await load();
    const page = mergeAuditPage(q({ cursor: { dir: 'older', ts: T_TIE, id: rid(1) } }), [[], []]);
    expect(page.rows).toEqual([]);
    expect(page.older).toBeNull();
  });

  it('newer page across a tie: ascending ties then newer, keep the 50 closest, shown newest first', async () => {
    const { mergeAuditPage } = await load();
    // Cursor = (T_TIE, id 60) was the first shown row. Ties above it (asc): ids 61…80 (20). Newer (asc): 31 rows.
    const ties = Array.from({ length: 20 }, (_, i) => row(61 + i, T_TIE));
    const newer = Array.from({ length: 31 }, (_, i) => row(700 + i, `2026-12-12T05:${String(i).padStart(2, '0')}:00.25+00:00`));
    const page = mergeAuditPage(q({ cursor: { dir: 'newer', ts: T_TIE, id: rid(60) } }), [ties, newer]);
    const asc = [...ties, ...newer].slice(0, 50);
    const shown = [...asc].reverse();
    expect(page.rows.map((r) => r.id)).toEqual(shown.map((r) => r.id));
    expect(page.newer).toEqual({ ts: shown[0]?.occurred_at, id: shown[0]?.id });
    expect(page.older).toEqual({ ts: T_TIE, id: rid(61) });
  });

  it('newest newer page (< 51 rows) → no newer link, older = last shown', async () => {
    const { mergeAuditPage } = await load();
    const ties = [row(61, T_TIE), row(62, T_TIE)];
    const newer2 = [row(700, '2026-12-12T05:00:00.25+00:00')];
    const page2 = mergeAuditPage(q({ cursor: { dir: 'newer', ts: T_TIE, id: rid(60) } }), [ties, newer2]);
    expect(page2.rows.map((r) => r.id)).toEqual([rid(700), rid(62), rid(61)]);
    expect(page2.newer).toBeNull();
    expect(page2.older).toEqual({ ts: T_TIE, id: rid(61) });
  });
});

// Permissive fake of the supabase-js client: every builder method is recorded and returns the builder; awaiting the
// builder resolves (once) to the configured reply. Replies are handed out in `from()` call order.
type Reply = { data: Row[] | null; error: { message: string } | null } | Error;
function fakeClient(replies: Reply[], opts: { throwOnFrom?: boolean } = {}) {
  const calls: { from: string[]; chains: Array<Array<[string, unknown[]]>> } = { from: [], chains: [] };
  let i = 0;
  const client = {
    from(table: string) {
      if (opts.throwOnFrom) throw new Error('boom');
      calls.from.push(table);
      const reply = replies[Math.min(i, replies.length - 1)];
      i += 1;
      const chain: Array<[string, unknown[]]> = [];
      calls.chains.push(chain);
      const settled: Promise<unknown> = reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply);
      settled.catch(() => undefined);
      const builder: unknown = new Proxy(
        {},
        {
          get(_t, prop) {
            if (prop === 'then') return settled.then.bind(settled);
            if (prop === 'catch') return settled.catch.bind(settled);
            if (prop === 'finally') return settled.finally.bind(settled);
            return (...args: unknown[]) => {
              chain.push([String(prop), args]);
              return builder;
            };
          },
        },
      );
      return builder;
    },
  };
  return { client, calls };
}

describe('loadAuditPage (reads under the viewer session; never throws; UX-AC-20 read error)', () => {
  it('first page: one read of console_audit_events with exactly the API select list, center id and limit 51', async () => {
    const { loadAuditPage } = await load();
    const rows = [row(3, T_TIE), row(2, T_TIE)];
    const { client, calls } = fakeClient([{ data: rows, error: null }]);
    const res = await loadAuditPage(client, q({}));
    expect(res).toEqual({ ok: true, rows, older: null, newer: null });
    expect(calls.from).toEqual(['console_audit_events']);
    const chain = calls.chains[0] ?? [];
    const select = chain.find(([m]) => m === 'select');
    expect(select, 'select() called').toBeDefined();
    const cols = String(select?.[1][0]).split(',').map((c) => c.trim());
    expect([...cols].sort()).toEqual([...SELECT_COLUMNS].sort());
    const text = JSON.stringify(chain);
    expect(text).toContain(CENTER_ID);
    expect(text).toContain('51');
    expect(text).not.toContain('request_id');
  });

  it('older cursor: two reads (Promise.all), merged ties then older', async () => {
    const { loadAuditPage } = await load();
    const ties = [row(9, T_TIE)];
    const older = [row(3, tsAt(1)), row(2, tsAt(0))];
    const { client, calls } = fakeClient([
      { data: ties, error: null },
      { data: older, error: null },
    ]);
    const res = await loadAuditPage(client, q({ cursor: { dir: 'older', ts: T_TIE, id: rid(10) } }));
    expect(calls.from).toEqual(['console_audit_events', 'console_audit_events']);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.rows.map((r) => r.id)).toEqual([rid(9), rid(3), rid(2)]);
      expect(res.older).toBeNull();
      expect(res.newer).toEqual({ ts: T_TIE, id: rid(9) });
    }
    expect(JSON.stringify(calls.chains)).toContain(T_TIE);
  });

  it('an error on any read → { ok: false }', async () => {
    const { loadAuditPage } = await load();
    const first = fakeClient([{ data: null, error: { message: 'permission denied' } }]);
    expect(await loadAuditPage(first.client, q({}))).toEqual({ ok: false });
    const second = fakeClient([
      { data: [row(9, T_TIE)], error: null },
      { data: null, error: { message: 'timeout' } },
    ]);
    expect(await loadAuditPage(second.client, q({ cursor: { dir: 'older', ts: T_TIE, id: rid(10) } }))).toEqual({ ok: false });
  });

  it('null data without an error → { ok: false }', async () => {
    const { loadAuditPage } = await load();
    const { client } = fakeClient([{ data: null, error: null }]);
    expect(await loadAuditPage(client, q({}))).toEqual({ ok: false });
  });

  it('a rejected read or a throwing client → { ok: false }, never throws', async () => {
    const { loadAuditPage } = await load();
    const rejected = fakeClient([new Error('network down')]);
    await expect(loadAuditPage(rejected.client, q({}))).resolves.toEqual({ ok: false });
    const throwing = fakeClient([], { throwOnFrom: true });
    await expect(loadAuditPage(throwing.client, q({}))).resolves.toEqual({ ok: false });
  });
});

// ============================================================================================================
// A12b (owner ruling 13 Dec 14:03 IST, reviewer #3; spec ec54e2d API "Audit read"): the audit read selects
// `id:id::text`, so the bigint id is a string end to end (cursor, merge, keys) and never passes through a JS number.
// Expected RED today: the select reads a bare `id`, which PostgREST returns as a JSON number, so an id above 2^53 is
// rounded before it becomes the cursor. The fake below answers like PostgREST: a raw JSON body parsed with JSON.parse,
// where the id is a JSON string only when the select casts it to text.
// ============================================================================================================

/** An id above Number.MAX_SAFE_INTEGER (2^53 + 1): JSON.parse of the bare number gives 9007199254740992. */
const BIG_ID = '9007199254740993';
const MAX_ID = '9223372036854775807';

/** Every read answers the same rows; each id is written into the raw JSON as a number, or as a string when the
 *  select holds `id:id::text`, then parsed with JSON.parse (as supabase-js does with the PostgREST body). */
function postgrestLikeClient(ids: string[], ts: (i: number) => string) {
  const selects: string[] = [];
  const client = {
    from() {
      let select = '';
      const builder: unknown = new Proxy(
        {},
        {
          get(_t, prop) {
            if (prop === 'then') {
              const asText = /(^|,)\s*id:id::text\s*(,|$)/.test(select);
              const body = `[${ids
                .map((id, i) => `{"id":${asText ? JSON.stringify(id) : id},"occurred_at":${JSON.stringify(ts(i))}}`)
                .join(',')}]`;
              const reply = Promise.resolve({ data: JSON.parse(body) as unknown, error: null });
              return reply.then.bind(reply);
            }
            return (...args: unknown[]) => {
              if (prop === 'select') {
                select = String(args[0]);
                selects.push(select);
              }
              return builder;
            };
          },
        },
      );
      return builder;
    },
  };
  return { client, selects };
}

describe('A12b #3: the audit id is a string end to end (id:id::text; no JS number)', () => {
  it('loadAuditPage selects the id as text (`id:id::text`), never a bare `id`', async () => {
    const { loadAuditPage } = await load();
    const { client, selects } = postgrestLikeClient([BIG_ID], () => T_TIE);
    await loadAuditPage(client, q({}));
    expect(selects.length).toBe(1);
    const cols = selects[0]!.split(',').map((c) => c.trim());
    expect(cols, 'the id is cast to text in the select').toContain('id:id::text');
    expect(cols, 'no bare id column (a JSON number above 2^53 loses precision)').not.toContain('id');
  });

  it('a bigint id above Number.MAX_SAFE_INTEGER round-trips unchanged into the rows and the older cursor', async () => {
    const { loadAuditPage } = await load();
    // 51 rows newest first on distinct timestamps; the 50th (last shown) carries the big id.
    const ids = Array.from({ length: 51 }, (_, i) => (i === 49 ? BIG_ID : String(1_000_000 - i)));
    const ts = (i: number) => `2026-12-12T04:${String(59 - i).padStart(2, '0')}:00.123456+00:00`;
    const { client } = postgrestLikeClient(ids, ts);
    const res = await loadAuditPage(client, q({}));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.rows).toHaveLength(50);
    for (const r of res.rows) expect(typeof r.id, 'every row id is a string').toBe('string');
    expect(res.rows[49]!.id, 'the row id is exact').toBe(BIG_ID);
    expect(res.older, 'the older cursor carries the exact id').toEqual({ ts: ts(49), id: BIG_ID });
  });

  it('newer cursor page: the newer link carries the exact big id (first shown row)', async () => {
    const { loadAuditPage } = await load();
    // Newer read (ascending): ties first (none), then 51 newer rows; the 50 closest are kept and reversed, so the
    // first shown row is the 50th read row.
    const ids = Array.from({ length: 51 }, (_, i) => (i === 49 ? BIG_ID : String(2_000_000 + i)));
    const ts = (i: number) => `2026-12-12T05:${String(i).padStart(2, '0')}:00.000001+00:00`;
    const { client } = postgrestLikeClient([], () => T_TIE);
    const big = postgrestLikeClient(ids, ts);
    let n = 0;
    const two = { from: () => (n++ === 0 ? client.from() : big.client.from()) };
    const res = await loadAuditPage(two, q({ cursor: { dir: 'newer', ts: T_TIE, id: '1' } }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.rows[0]!.id).toBe(BIG_ID);
    expect(res.newer, 'the newer cursor carries the exact id').toEqual({ ts: ts(49), id: BIG_ID });
  });

  it('mergeAuditPage keeps string ids verbatim in both links, up to 2^63−1 (pin)', async () => {
    const { mergeAuditPage } = await load();
    const rows: Row[] = Array.from({ length: 51 }, (_, i) => ({ id: i === 49 ? MAX_ID : String(900 - i), occurred_at: tsAt(59 - i) }));
    const older = mergeAuditPage(q({}), [rows]);
    expect(older.older).toEqual({ ts: tsAt(10), id: MAX_ID });
    const newer = mergeAuditPage(q({ cursor: { dir: 'older', ts: T_TIE, id: '5' } }), [[{ id: MAX_ID, occurred_at: tsAt(1) }]]);
    expect(newer.newer).toEqual({ ts: tsAt(1), id: MAX_ID });
  });

  it('the cursor link id is the exact string: parseAuditParams(before=<ts>_<big id>) → auditReads filter `id lt.<big id>` (pin)', async () => {
    const { parseAuditParams, auditReads } = await load();
    const query = parseAuditParams({ before: `${TS}_${BIG_ID}` }, CA);
    expect(query.cursor).toEqual({ dir: 'older', ts: TS, id: BIG_ID });
    expect(JSON.stringify(auditReads(query))).toContain(`"lt.${BIG_ID}"`);
  });
});
