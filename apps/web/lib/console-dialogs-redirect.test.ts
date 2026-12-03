// @vitest-environment jsdom
// 02 step 34 follow-up (reviewer step 34 nit #3, owner 3 Dec). When a console server action redirects (console-admin
// `unauthorized` / `pin_change_required` → /console/access-changed, spec §10; or lost admission), Next rejects the
// client-side action promise with its redirect error (server-action-reducer: `reject(createRedirectErrorForAction())`)
// while it navigates. The dialogs wrap the action in `try { … } catch { r = { ok: false, code: 'error' } }`, so the
// redirect is swallowed and "Something went wrong. Try again." flashes before the access-changed page
// (AddPersonDialog, PersonRowActions' ResetPinDialog, ConfirmWithReasonDialog — used by Remove and by center
// deactivate/reactivate — and NewCenterDialog).
// Expected: on Next's redirect error the dialog renders no generic error and lets the rejection propagate (rethrown,
// e.g. `unstable_rethrow` / `isRedirectError`), so it reaches Next's global unhandled-rejection redirect handler.
// Any other rejection still shows the generic error (guards).
//
// Harness: the web app has no React Testing Library, so this renders with react-dom/client + act() in vitest's jsdom
// environment (jsdom is the resolved peer of the web app's vitest). The file is `.ts` (vitest includes
// lib/**/*.test.ts only), so elements are built with createElement. The redirect error is built exactly as Next does
// (getRedirectError + `handled = true`). Server actions and next/navigation are mocked. While a case runs, process
// `unhandledRejection` listeners are swapped for a recorder (restored after), so a rethrow is observed, not reported.
// Fixture phone +91 90000 00342 only; ids are fixture-style UUIDs.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getRedirectError } from 'next/dist/client/components/redirect';

const router = { refresh: vi.fn(), push: vi.fn(), replace: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/console', useSearchParams: () => new URLSearchParams() }));

vi.mock('@/app/console/actions', () => ({
  createCenter: vi.fn(),
  deactivateCenter: vi.fn(),
  reactivateCenter: vi.fn(),
  addPerson: vi.fn(),
  removeRole: vi.fn(),
  resetPin: vi.fn(),
}));

import * as actions from '@/app/console/actions';
import { AddPersonDialog } from '@/components/console/AddPersonDialog';
import { NewCenterButton } from '@/components/console/NewCenterDialog';
import { PersonRowActions } from '@/components/console/PersonRowActions';
import { CenterStatusAction } from '@/components/console/CenterStatusAction';
import { ConfirmWithReasonDialog } from '@/components/ui/ConfirmWithReasonDialog';

const GENERIC = 'Something went wrong. Try again.';
const ACCESS_CHANGED = '/console/access-changed';
const CENTER_ID = '10000000-0000-4000-8000-00000000000a';
const PERSON = {
  assignmentId: '30000000-0000-4000-8000-0000000000aa',
  userId: '00000000-0000-4000-8000-0000000000aa',
  name: 'E2E Tmp staff',
  maskedPhone: '+91 •••••• 0342',
};

/** Next's client-side redirect rejection for a server action (server-action-reducer createRedirectErrorForAction). */
function nextActionRedirect(): Error {
  const e = getRedirectError(ACCESS_CHANGED, 'push' as never) as Error & { handled?: boolean };
  e.handled = true;
  return e;
}

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // jsdom has HTMLDialogElement but no modal behaviour; Modal only needs open/close.
  const proto = HTMLDialogElement.prototype as HTMLDialogElement & Record<string, unknown>;
  if (typeof proto.showModal !== 'function') proto.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
  if (typeof proto.close !== 'function') proto.close = function (this: HTMLDialogElement) { this.removeAttribute('open'); };
});

let container: HTMLDivElement;
let root: Root;
let sawGeneric: boolean;
let observer: MutationObserver;
let unhandled: unknown[];
let savedListeners: NodeJS.UnhandledRejectionListener[];
const recordUnhandled: NodeJS.UnhandledRejectionListener = (reason) => {
  unhandled.push(reason);
};

beforeEach(() => {
  vi.clearAllMocks();
  unhandled = [];
  savedListeners = process.listeners('unhandledRejection');
  process.removeAllListeners('unhandledRejection');
  process.on('unhandledRejection', recordUnhandled);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  sawGeneric = false;
  // Any frame that ever showed the generic copy counts (the flash before navigation), not only the final DOM.
  observer = new MutationObserver(() => {
    if (document.body.textContent?.includes(GENERIC)) sawGeneric = true;
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
});

afterEach(async () => {
  observer.disconnect();
  await act(async () => root.unmount());
  container.remove();
  process.removeListener('unhandledRejection', recordUnhandled);
  for (const l of savedListeners) process.on('unhandledRejection', l);
});

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

async function render(el: ReactElement) {
  await act(async () => {
    root.render(el);
  });
}

function setValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

async function fill(selector: string, value: string) {
  const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
  expect(el, `field ${selector}`).not.toBeNull();
  await act(async () => setValue(el!, value));
}

async function clickButton(startsWith: string) {
  const btn = Array.from(document.querySelectorAll('button')).find((b) => (b.textContent ?? '').trim().startsWith(startsWith));
  expect(btn, `button "${startsWith}"`).toBeDefined();
  await act(async () => btn!.click());
}

/** Clicks the dialog's submit button and lets the rejected action settle (and any rethrow surface). */
async function submitDialog() {
  const btn = document.querySelector<HTMLButtonElement>('dialog form button[type="submit"]');
  expect(btn, 'dialog submit button').not.toBeNull();
  await act(async () => {
    btn!.click();
    await tick();
  });
  await act(async () => {
    await tick(20);
  });
}

type Case = {
  name: string;
  /** The mocked server action the dialog calls. */
  action: () => ReturnType<typeof vi.fn>;
  /** Renders the dialog open, with valid values, ready to submit. */
  open: () => Promise<void>;
};

const CASES: Case[] = [
  {
    name: 'NewCenterDialog (createCenter)',
    action: () => vi.mocked(actions.createCenter),
    open: async () => {
      await render(createElement(NewCenterButton));
      await clickButton('+ New center');
      await fill('dialog input[type="text"]', 'E2E Tmp Center');
    },
  },
  {
    name: 'AddPersonDialog (addPerson)',
    action: () => vi.mocked(actions.addPerson),
    open: async () => {
      await render(
        createElement(AddPersonDialog, { role: 'staff', centerId: CENTER_ID, centerName: 'E2E Center', viewer: 'center_admin', onClose: () => {} }),
      );
      await fill('dialog input[type="text"]', 'E2E Tmp staff');
      await fill('dialog input[type="tel"]', '9000000342');
    },
  },
  {
    name: 'PersonRowActions → ResetPinDialog (resetPin)',
    action: () => vi.mocked(actions.resetPin),
    open: async () => {
      await render(createElement(PersonRowActions, { person: PERSON, centerName: 'E2E Center', centerId: CENTER_ID }));
      await clickButton('Reset PIN');
      await fill('dialog textarea', 'E2E forgot PIN');
    },
  },
  {
    name: 'PersonRowActions → ConfirmWithReasonDialog Remove (removeRole)',
    action: () => vi.mocked(actions.removeRole),
    open: async () => {
      await render(createElement(PersonRowActions, { person: PERSON, centerName: 'E2E Center', centerId: CENTER_ID }));
      await clickButton('Remove');
      await fill('dialog textarea', 'E2E left the center');
    },
  },
  {
    name: 'CenterStatusAction → ConfirmWithReasonDialog Deactivate (deactivateCenter)',
    action: () => vi.mocked(actions.deactivateCenter),
    open: async () => {
      await render(createElement(CenterStatusAction, { centerId: CENTER_ID, name: 'E2E Center', isActive: true }));
      await clickButton('Deactivate center');
      await fill('dialog textarea', 'E2E pilot ended');
    },
  },
  {
    name: 'CenterStatusAction → ConfirmWithReasonDialog Reactivate (reactivateCenter)',
    action: () => vi.mocked(actions.reactivateCenter),
    open: async () => {
      await render(createElement(CenterStatusAction, { centerId: CENTER_ID, name: 'E2E Center', isActive: false }));
      await clickButton('Reactivate center');
      await fill('dialog textarea', 'E2E pilot resumed');
    },
  },
];

describe('console dialogs: a server-action redirect is not shown as a generic error (reviewer step 34 #3)', () => {
  for (const c of CASES) {
    it(`${c.name}: Next redirect rejection → no "${GENERIC}", the same redirect error is rethrown`, async () => {
      const redirectError = nextActionRedirect();
      c.action().mockRejectedValue(redirectError);
      await c.open();
      await submitDialog();
      expect(c.action(), 'the action was called once').toHaveBeenCalledTimes(1);
      expect(sawGeneric, 'generic error rendered at some point').toBe(false);
      expect(document.body.textContent).not.toContain(GENERIC);
      expect(unhandled, 'the redirect rejection propagates out of the submit handler').toContain(redirectError);
    });

    it(`${c.name}: any other rejection still shows "${GENERIC}" and is not rethrown [guard]`, async () => {
      c.action().mockRejectedValue(new Error('e2e transport failure'));
      await c.open();
      await submitDialog();
      expect(c.action()).toHaveBeenCalledTimes(1);
      expect(document.body.textContent).toContain(GENERIC);
      expect(unhandled).toEqual([]);
    });
  }

  it('harness self-check: an async submit handler that rethrows is recorded as an unhandled rejection [guard]', async () => {
    const thrown = nextActionRedirect();
    const Probe = () =>
      createElement(
        'dialog',
        { open: true },
        createElement(
          'form',
          {
            onSubmit: async (e: Event) => {
              e.preventDefault();
              await Promise.resolve();
              throw thrown;
            },
          },
          createElement('button', { type: 'submit' }, 'Go'),
        ),
      );
    await render(createElement(Probe));
    await submitDialog();
    expect(unhandled).toEqual([thrown]);
  });

  it(`ConfirmWithReasonDialog (shared component, direct onConfirm): Next redirect rejection → no "${GENERIC}", rethrown`, async () => {
    const redirectError = nextActionRedirect();
    const onConfirm = vi.fn(async () => {
      throw redirectError;
    });
    await render(
      createElement(ConfirmWithReasonDialog, {
        title: 'Remove E2E Tmp staff from E2E Center?',
        consequence: 'They lose access here at once.',
        confirmLabel: 'Remove',
        tone: 'danger',
        surface: 'person',
        onConfirm,
        onClose: () => {},
      }),
    );
    await fill('dialog textarea', 'E2E left the center');
    await submitDialog();
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(sawGeneric).toBe(false);
    expect(unhandled).toContain(redirectError);
  });
});
