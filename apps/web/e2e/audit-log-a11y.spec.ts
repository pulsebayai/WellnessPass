// 07-A step A9 (batch WB): audit page accessibility (UX-AC-22; spec UX §2a, §2e "Narrow", §0). First assertion of every
// test: the plan A9 guard `heading "Audit log"` ("07 audit page not built"), red until the page exists.
// Viewer: fixture platform admin …0004 (auth.setup storageState, 0 pin-login calls) with wp_active_center = a throwaway
// center e2e-tmp-<runId>-<n>; one member-pool account (+91 90000 6xxxx–9xxxx, never deleted, D-38) attached there and
// paused through the real SQL functions, plus 52 one-credit grants (order refs `E2E-AUDIT-<runId>-K-<k>`) so the
// credit filter has two pages. Service key: local stack and hosted dev only (skipped on staging). Not @smoke.
// Checks: ≥ 1024 px a table with a caption and `scope="col"` headers; 360 px cards (`<ol>` of `<li>` with a `<dl>`),
// no horizontal scroll, filters stacked; TAB order filters → Apply → Clear → member links → paging links; axe 0
// serious/critical at both widths (axe's color-contrast rule covers the 4.5:1 text contrast).
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { PHONES, storageFor } from './helpers';
import {
  attachPoolMember,
  createPoolMember,
  createThrowawayCenter,
  deactivateThrowawayCenters,
  fixtureUserId,
  hasServiceKey,
  recordPoolGrants,
  runId,
  setPoolMembershipStatus,
  type ThrowawayCenter,
} from './test-utils/admin-db';

const NEEDS_KEY = 'needs a service key for a throwaway center and pool member (local and dev only)';
const BASE_URL = process.env.WP_BASE_URL ?? 'http://localhost:3000';
const HEADERS = ['Time', 'Who', 'Action', 'About', 'Reason', 'Details'];

const main = (page: Page) => page.getByRole('main');
const entries = (page: Page) => page.getByTestId('audit-entry').locator('visible=true');

async function guard(page: Page) {
  await expect(page.getByRole('heading', { name: 'Audit log' }), '07 audit page not built').toBeVisible();
}

async function setActiveCenterCookie(context: BrowserContext, value: string) {
  const u = new URL(BASE_URL);
  await context.clearCookies({ name: 'wp_active_center' });
  await context.addCookies([
    { name: 'wp_active_center', value, domain: u.hostname, path: '/console', httpOnly: true, secure: u.protocol === 'https:', sameSite: 'Lax' },
  ]);
}

async function expectNoSeriousAxeViolations(page: Page, what: string) {
  const results = await new AxeBuilder({ page }).analyze();
  const bad = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`), `${what}: axe serious/critical`).toEqual([]);
}

type Fixture = { center: ThrowawayCenter; memberName: string };
let fixtureP: Promise<Fixture> | null = null;
function fixture(): Promise<Fixture> {
  fixtureP ??= (async () => {
    const paId = await fixtureUserId(PHONES.platformAdmin);
    const center = await createThrowawayCenter();
    const user = await createPoolMember();
    const membershipId = await attachPoolMember({ user, center, actorId: paId });
    await recordPoolGrants({ membershipId, count: 52, credits: 1, orderPrefix: `E2E-AUDIT-${runId()}-K`, actorId: paId });
    await setPoolMembershipStatus({ membershipId, status: 'paused', reason: `E2E audit ${runId()} a11y pause`, actorId: paId });
    return { center, memberName: user.name };
  })().catch((e) => {
    fixtureP = null;
    throw e;
  });
  return fixtureP;
}

async function openAt(page: Page, context: BrowserContext, query = '') {
  const f = await fixture();
  await setActiveCenterCookie(context, f.center.id);
  const res = await page.goto(`/console/audit${query}`);
  expect(res?.status()).toBe(200);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Audit log');
  return f;
}

test.describe('07 audit page a11y: platform admin …0004 at a throwaway center (storageState)', () => {
  test.use({ storageState: storageFor('pa') });

  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  test('UX-AC-22 ≥ 1024 px: a table with a caption and scope="col" headers; axe 0 serious/critical', async ({ page, context }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/console/audit');
    await guard(page);
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.setTimeout(120_000);
    const f = await openAt(page, context);

    const table = main(page).getByRole('table');
    await expect(table).toHaveCount(1);
    await expect(table).toBeVisible();
    await expect(table.locator('caption')).toHaveText(`Audit log for ${f.center.name}`);
    const ths = table.locator('thead th');
    expect((await ths.allInnerTexts()).map((t) => t.trim()), 'column headers').toEqual(HEADERS);
    expect(await ths.evaluateAll((els) => els.map((e) => e.getAttribute('scope'))), 'every header scope="col"').toEqual(HEADERS.map(() => 'col'));
    await expect(entries(page)).toHaveCount(50);
    expect(await entries(page).evaluateAll((els) => [...new Set(els.map((e) => e.tagName.toLowerCase()))]), 'entries are table rows').toEqual(['tr']);
    await expectNoSeriousAxeViolations(page, '1280 px');
  });

  test('UX-AC-22 360 px: entries are cards (<ol> of <li> with a <dl>), no horizontal scroll, filters stacked; axe 0 serious/critical', async ({ page, context }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await page.goto('/console/audit');
    await guard(page);
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.setTimeout(120_000);
    await openAt(page, context);

    await expect(entries(page)).toHaveCount(50);
    const shape = await entries(page).evaluateAll((els) =>
      els.map((e) => ({ tag: e.tagName.toLowerCase(), parent: e.parentElement?.tagName.toLowerCase() ?? '', dl: e.querySelectorAll('dl').length })),
    );
    for (const [i, s] of shape.entries()) {
      expect(s.tag, `card ${i} is an <li>`).toBe('li');
      expect(s.parent, `card ${i} sits in an <ol>`).toBe('ol');
      expect(s.dl, `card ${i} holds one <dl>`).toBe(1);
    }
    await expect(main(page).getByRole('table').locator('visible=true'), 'no visible table below 768 px').toHaveCount(0);

    const overflow = await page.evaluate(() => {
      const d = document.documentElement;
      return { scroll: d.scrollWidth, client: d.clientWidth };
    });
    expect(overflow.scroll, 'no horizontal scroll at 360 px').toBeLessThanOrEqual(overflow.client);

    const boxes = [];
    for (const label of ['From', 'To', 'Category']) {
      const b = await main(page).getByLabel(label, { exact: true }).boundingBox();
      expect(b, `${label} rendered`).not.toBeNull();
      boxes.push({ label, ...b! });
    }
    for (let i = 1; i < boxes.length; i++) {
      const prev = boxes[i - 1]!;
      const cur = boxes[i]!;
      expect(cur.y, `${cur.label} sits below ${prev.label} (stacked)`).toBeGreaterThanOrEqual(prev.y + prev.height - 1);
    }
    await expectNoSeriousAxeViolations(page, '360 px');
  });

  test('UX-AC-22 keyboard: TAB order filters → Apply filters → Clear filters → member links → paging links', async ({ page, context }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/console/audit');
    await guard(page);
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.setTimeout(120_000);
    const f = await openAt(page, context, '?category=credit');
    await expect(entries(page)).toHaveCount(50);
    await expect(main(page).getByRole('link', { name: 'Older entries →', exact: true })).toBeVisible();

    await page.getByRole('heading', { level: 1 }).focus();
    const order: string[] = [];
    for (let i = 0; i < 160; i++) {
      await page.keyboard.press('Tab');
      const what = await page.evaluate(() => {
        const a = document.activeElement as HTMLElement | null;
        const m = document.querySelector('main');
        if (!a || !m || !m.contains(a)) return 'outside';
        const tag = a.tagName.toLowerCase();
        const text = (a.textContent ?? '').replace(/\s+/g, ' ').trim();
        if (tag === 'input' || tag === 'select') return 'filter';
        if (tag === 'button' && text === 'Apply filters') return 'apply';
        if (tag === 'a' && text === 'Clear filters') return 'clear';
        const href = a.getAttribute('href') ?? '';
        if (tag === 'a' && /^\/console\/members\/[0-9a-f-]{36}$/i.test(href)) return 'member';
        if (tag === 'a' && (text === 'Older entries →' || text === '← Newer entries')) return 'paging';
        return `other:${tag}:${text.slice(0, 40)}`;
      });
      if (what === 'outside') {
        if (order.length > 0) break;
        continue;
      }
      order.push(what);
    }
    const rank: Record<string, number> = { filter: 0, apply: 1, clear: 2, member: 3, paging: 4 };
    const ranked = order.filter((w) => w in rank);
    for (const k of Object.keys(rank)) expect(ranked, `TAB reaches ${k}`).toContain(k);
    for (let i = 1; i < ranked.length; i++) {
      expect(rank[ranked[i]!]!, `TAB order: ${ranked[i - 1]} before ${ranked[i]} (sequence ${ranked.join(',')})`).toBeGreaterThanOrEqual(rank[ranked[i - 1]!]!);
    }
    expect(ranked.filter((w) => w === 'filter').length, 'From, To, Category, Scope').toBe(4);
    expect(ranked.filter((w) => w === 'member').length, `member links to ${f.memberName}`).toBeGreaterThan(0);
  });
});
