// @vitest-environment jsdom
// 07-A step A12b (owner ruling 13 Dec 14:03 IST, "approve all"; reviewer #6 and #7; spec ec54e2d Reliability, API
// "Client contract (D-48)", UX §1 Layout, UX-AC-10 new case; UX §1c / UX-AC-7 focus).
//
// #6 Idempotency key of the Adjust credits dialog (D-48): a NEW key after any definite answer (ok or a refusal such as
//    `would_go_negative`, `center_inactive`, `already_refunded`), the SAME key only after no answer. "No answer" reaches
//    the dialog in two forms: the server action rejects (network error, the browser's request lost), or the action
//    returns `{ok:false, code:'error'}`, which is what `consoleAdmin` (lib/supabase-server.ts) returns for a fetch
//    failure, its 15 s timeout and a 5xx/non-JSON reply. A changed value always gets a new key (existing rule).
//    Expected RED today on every "definite answer → new key" case: the dialog's `nextKey` keeps the key while the
//    values are unchanged, so the retry replays the stored refusal. The no-answer and changed-value cases are green
//    pins (unchanged behaviour).
// #7 Linked mode ("Give back 1 credit…"): when the dialog closes after the opener row button is gone (the refresh after
//    `already_refunded` removed it), focus moves to `#history-heading` (the history h2), not to <body>.
//    Expected RED today: the dialog moves focus to the h2 only after a success.
//
// Harness as console-dialogs-redirect.test.ts: react-dom/client + act() in jsdom, elements built with createElement
// (vitest collects lib/**/*.test.ts only); the server action and next/navigation are mocked. Ids are fixture-style
// UUIDs; no phone, no member data.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, useState, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const router = { refresh: vi.fn(), push: vi.fn(), replace: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/console/members/x', useSearchParams: () => new URLSearchParams() }));

vi.mock('@/app/console/actions', () => ({
  adjustCredits: vi.fn(),
  recordGrant: vi.fn(),
}));

import * as actions from '@/app/console/actions';
import { AdjustCreditsDialog } from '@/components/console/AdjustCreditsDialog';

const CENTER_ID = '10000000-0000-4000-8000-0000000000c7';
const MEMBERSHIP_ID = '20000000-0000-4000-8000-0000000000c7';
const VISIT_ID = '40000000-0000-4000-8000-0000000000c7';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Sent = { idempotencyKey: string; centerId: string; membershipId: string; quantity: number; reason: string; visitId: string | null };
type Reply = Record<string, unknown> | Error;

const adjust = () => vi.mocked(actions.adjustCredits);
const sent = (): Sent[] => adjust().mock.calls.map((c) => c[0] as unknown as Sent);

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // jsdom has HTMLDialogElement but no modal behaviour; Modal only needs open/close.
  const proto = HTMLDialogElement.prototype as HTMLDialogElement & Record<string, unknown>;
  if (typeof proto.showModal !== 'function') proto.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
  if (typeof proto.close !== 'function') proto.close = function (this: HTMLDialogElement) { this.removeAttribute('open'); };
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = '';
});

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

/** Replies handed out in call order (the last one repeats); an Error rejects (no answer). */
function replies(...rs: Reply[]) {
  let i = 0;
  adjust().mockImplementation(async () => {
    const r = rs[Math.min(i, rs.length - 1)]!;
    i += 1;
    if (r instanceof Error) throw r;
    return r as never;
  });
}

async function render(el: ReactElement) {
  await act(async () => {
    root.render(el);
  });
}

function dialogProps(linked: boolean, onClose: () => void = () => undefined) {
  return {
    centerId: CENTER_ID,
    centerName: 'E2E Center',
    membershipId: MEMBERSHIP_ID,
    memberName: 'E2E Tmp Member',
    balance: 3,
    paused: false,
    viewer: 'center_admin' as const,
    linked: linked ? { visitId: VISIT_ID, tokenNo: 12, date: '12 Dec 2026' } : null,
    onClose,
  };
}

function setValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function q<T extends Element>(selector: string): T {
  const el = document.querySelector<T>(selector);
  expect(el, `element ${selector}`).not.toBeNull();
  return el!;
}

function buttonExact(text: string): HTMLButtonElement {
  const btn = Array.from(document.querySelectorAll('dialog button')).find((b) => (b.textContent ?? '').trim() === text);
  expect(btn, `button "${text}"`).toBeDefined();
  return btn as HTMLButtonElement;
}

async function click(el: HTMLElement) {
  await act(async () => {
    el.click();
    await tick();
  });
  await act(async () => {
    await tick(10);
  });
}

/** Step 1 (top button): direction, credits, reason; then "Review change" → step 2. */
async function fillAndReview(o: { direction: 'add' | 'remove'; credits: string; reason: string }) {
  await click(q<HTMLInputElement>(`dialog input[type="radio"][value="${o.direction}"]`));
  await act(async () => setValue(q<HTMLInputElement>('dialog input[inputmode="numeric"]'), o.credits));
  await act(async () => setValue(q<HTMLTextAreaElement>('dialog textarea'), o.reason));
  await review();
}

async function review() {
  await click(buttonExact('Review change'));
  expect(document.body.textContent, 'step 2 "Check the change"').toContain('Check the change');
}

/** Presses the step-2 primary and waits until the answer has been handled. */
async function send(label: string) {
  const before = adjust().mock.calls.length;
  await click(buttonExact(label));
  expect(adjust().mock.calls.length, `one more send after "${label}"`).toBe(before + 1);
}

function keysOf(): [string, string] {
  const s = sent();
  expect(s.length, 'two sends').toBe(2);
  const [a, b] = [s[0]!, s[1]!];
  expect(a.idempotencyKey, 'first key is a UUID').toMatch(UUID_RE);
  expect(b.idempotencyKey, 'second key is a UUID').toMatch(UUID_RE);
  const strip = ({ idempotencyKey: _k, ...rest }: Sent) => rest;
  expect(strip(b), 'the retry sends unchanged values').toEqual(strip(a));
  return [a.idempotencyKey, b.idempotencyKey];
}

describe('#6 Adjust dialog key (D-48, UX-AC-10 new case): a new key after any definite answer', () => {
  // Refusals that keep the dialog on step 2 with an alert; the primary is pressed again with unchanged values.
  const STAY_ON_CHECK: Array<Record<string, unknown>> = [
    { ok: false, code: 'center_inactive' },
    { ok: false, code: 'rate_limited' },
    { ok: false, code: 'forbidden' },
    { ok: false, code: 'idempotency_conflict' },
    { ok: false, code: 'not_found' },
    { ok: false, code: 'invalid_request' },
  ];
  for (const refusal of STAY_ON_CHECK) {
    it(`refusal ${String(refusal.code)} → the unchanged retry sends a NEW idempotency key`, async () => {
      replies(refusal, { ok: true, entryId: '50000000-0000-4000-8000-0000000000c7', balance: 4, visitId: null });
      await render(createElement(AdjustCreditsDialog, dialogProps(false)));
      await fillAndReview({ direction: 'add', credits: '1', reason: 'E2E adjust key rule' });
      await send('Add 1 credit');
      expect(document.body.textContent, 'the dialog is still on step 2 after the refusal').toContain('Check the change');
      await send('Add 1 credit');
      const [k1, k2] = keysOf();
      expect(k2, `a definite answer (${String(refusal.code)}) → a new key, never the replayed refusal`).not.toBe(k1);
    });
  }

  it('refusal would_go_negative (back on step 1) → "Review change" with unchanged values → the retry sends a NEW key', async () => {
    replies({ ok: false, code: 'would_go_negative', balance: 3 }, { ok: true, entryId: '50000000-0000-4000-8000-0000000000c8', balance: 2, visitId: null });
    await render(createElement(AdjustCreditsDialog, dialogProps(false)));
    await fillAndReview({ direction: 'remove', credits: '1', reason: 'E2E adjust key rule negative' });
    await send('Remove 1 credit');
    expect(buttonExact('Review change'), 'back on step 1').toBeDefined();
    await review();
    await send('Remove 1 credit');
    const [k1, k2] = keysOf();
    expect(k2, 'would_go_negative is a definite answer → a new key (the balance may have changed since)').not.toBe(k1);
  });

  it('linked mode: refusal already_refunded → the unchanged retry sends a NEW key', async () => {
    replies({ ok: false, code: 'already_refunded' });
    await render(createElement(AdjustCreditsDialog, dialogProps(true)));
    await act(async () => setValue(q<HTMLTextAreaElement>('dialog textarea'), 'E2E adjust key rule linked'));
    await review();
    await send('Add 1 credit');
    await send('Add 1 credit');
    const [k1, k2] = keysOf();
    expect(k2, 'already_refunded is a definite answer → a new key').not.toBe(k1);
  });

  it('after a success, a later send from a new dialog open uses a new key (pin)', async () => {
    replies({ ok: true, entryId: '50000000-0000-4000-8000-0000000000c9', balance: 4, visitId: null });
    await render(createElement(AdjustCreditsDialog, dialogProps(false)));
    await fillAndReview({ direction: 'add', credits: '1', reason: 'E2E adjust key rule ok' });
    await send('Add 1 credit');
    await act(async () => root.unmount());
    root = createRoot(container);
    await render(createElement(AdjustCreditsDialog, dialogProps(false)));
    await fillAndReview({ direction: 'add', credits: '1', reason: 'E2E adjust key rule ok' });
    await send('Add 1 credit');
    const [k1, k2] = keysOf();
    expect(k2).not.toBe(k1);
  });
});

describe('#6 Adjust dialog key (D-48): the same key only after no answer (pins, unchanged behaviour)', () => {
  it('the action rejects (network error, request lost) → the unchanged retry sends the SAME key', async () => {
    replies(new TypeError('Failed to fetch'), { ok: true, entryId: '50000000-0000-4000-8000-0000000000ca', balance: 4, visitId: null });
    await render(createElement(AdjustCreditsDialog, dialogProps(false)));
    await fillAndReview({ direction: 'add', credits: '1', reason: 'E2E adjust key rule lost' });
    await send('Add 1 credit');
    await send('Add 1 credit');
    const [k1, k2] = keysOf();
    expect(k2, 'no answer → same key').toBe(k1);
  });

  it("the action returns {ok:false, code:'error'} (consoleAdmin: fetch failure, timeout, 5xx) → the unchanged retry sends the SAME key", async () => {
    replies({ ok: false, code: 'error' }, { ok: true, entryId: '50000000-0000-4000-8000-0000000000cb', balance: 4, visitId: null });
    await render(createElement(AdjustCreditsDialog, dialogProps(false)));
    await fillAndReview({ direction: 'add', credits: '1', reason: 'E2E adjust key rule 5xx' });
    await send('Add 1 credit');
    await send('Add 1 credit');
    const [k1, k2] = keysOf();
    expect(k2, 'no answer (5xx / timeout) → same key').toBe(k1);
  });

  it('no answer, then Back + a changed value → a new key', async () => {
    replies(new TypeError('Failed to fetch'), { ok: true, entryId: '50000000-0000-4000-8000-0000000000cc', balance: 5, visitId: null });
    await render(createElement(AdjustCreditsDialog, dialogProps(false)));
    await fillAndReview({ direction: 'add', credits: '1', reason: 'E2E adjust key rule change' });
    await send('Add 1 credit');
    await click(buttonExact('Back'));
    await act(async () => setValue(q<HTMLInputElement>('dialog input[inputmode="numeric"]'), '2'));
    await review();
    await send('Add 2 credits');
    const s = sent();
    expect(s.length).toBe(2);
    expect(s[1]!.quantity).toBe(2);
    expect(s[1]!.idempotencyKey, 'a changed value → a new key').not.toBe(s[0]!.idempotencyKey);
  });
});

describe('#7 linked mode: closing after the opener row button is gone moves focus to #history-heading', () => {
  function Page({ onClosed }: { onClosed: () => void }) {
    const [open, setOpen] = useState(true);
    return createElement(
      'div',
      null,
      createElement('h2', { id: 'history-heading', tabIndex: -1 }, 'History at E2E Center'),
      open
        ? createElement(
            AdjustCreditsDialog,
            dialogProps(true, () => {
              setOpen(false);
              onClosed();
            }),
          )
        : null,
    );
  }

  it('already_refunded → the refresh removed the row button → Cancel → focus on the history h2, not <body>', async () => {
    replies({ ok: false, code: 'already_refunded' });
    // The row button "Give back 1 credit…" opened the dialog (Modal records it as the opener).
    const opener = document.createElement('button');
    opener.textContent = 'Give back 1 credit…';
    document.body.appendChild(opener);
    opener.focus();
    let closed = 0;
    await render(createElement(Page, { onClosed: () => (closed += 1) }));
    await act(async () => setValue(q<HTMLTextAreaElement>('dialog textarea'), 'E2E adjust stale linked'));
    await review();
    await send('Add 1 credit');
    expect(router.refresh, 'already_refunded refreshes the page').toHaveBeenCalled();
    // The refresh removes the row button.
    opener.remove();
    await click(buttonExact('Cancel'));
    expect(closed, 'dialog closed').toBe(1);
    expect(document.querySelector('dialog'), 'dialog gone').toBeNull();
    await act(async () => {
      await new Promise((r) => requestAnimationFrame(() => r(undefined)));
      await tick(20);
    });
    expect(document.activeElement?.id || document.activeElement?.tagName, 'focus after close').toBe('history-heading');
  });
});
