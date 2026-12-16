// @vitest-environment jsdom
// 08-A R2 N-2 (ux-08a.md §14 1, designer 16 Dec; reviewer N-2): `FocusHeadingOnChange`
// (`apps/web/components/console/FocusHeadingOnChange.tsx`) moves focus to the page h1 only when the watched value
// changes while that helper instance stays mounted. The previous value lives in a `useRef` inside the instance,
// initialised to the value at mount (first render compares equal, so no move); nothing is kept at module level, in
// sessionStorage or in a context that outlives the page, so unmounting clears it. Every arrival from another page is a
// first load and never moves focus.
// The pw halves are in e2e/centers-active.spec.ts and e2e/daily-counts.spec.ts (nav Staff → Centers; tab Live queue →
// Daily counts). This file pins the instance rule directly: a fresh instance after an unmount must not compare against
// the value the previous instance last saw.
// Red at the test commit: the helper keeps the last value in a module-level Map keyed by `scope`, so a new instance
// whose first value differs from the old instance's last value moves focus.
// Harness as settings-form.test.ts: react-dom/client + act() in jsdom, createElement. The helper is loaded with a
// non-literal specifier and a local props type (it receives `scope` as today; an extra prop is harmless if the builder
// no longer needs it). No personal data.
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';

type Props = { scope: string; value: string; headingId: string };
const HELPER_MODULE: string = '@/components/console/FocusHeadingOnChange';
async function load(): Promise<(p: Props) => unknown> {
  const m = (await import(/* @vite-ignore */ HELPER_MODULE)) as Record<string, unknown>;
  const c = m.FocusHeadingOnChange ?? m.default;
  expect(c, `${HELPER_MODULE} exports FocusHeadingOnChange`).toBeTypeOf('function');
  return c as (p: Props) => unknown;
}

const HEADING_ID = 'r2-n2-heading';
const SCOPE = 'centers-show';

let container: HTMLDivElement;
let root: Root;
let heading: HTMLHeadingElement;
let other: HTMLButtonElement;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  heading = document.createElement('h1');
  heading.id = HEADING_ID;
  heading.tabIndex = -1;
  heading.textContent = 'Centers';
  other = document.createElement('button');
  other.textContent = 'elsewhere';
  document.body.append(heading, other);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
});

async function show(Helper: (p: Props) => unknown, value: string, r: Root = root) {
  await act(async () => {
    r.render(createElement(Helper as never, { scope: SCOPE, value, headingId: HEADING_ID }));
  });
}

function focusElsewhere() {
  other.focus();
  expect(document.activeElement, 'precondition: focus is not on the h1').toBe(other);
}

describe('FocusHeadingOnChange: focus only on a change within one mounted instance (R2 N-2, ux §14 1)', () => {
  it('first render never moves focus', async () => {
    const Helper = await load();
    focusElsewhere();
    await show(Helper, 'inactive');
    expect(document.activeElement).toBe(other);
  });

  it('same instance, value changes (toggle / day link) → focus on the h1; re-render with the same value → no move', async () => {
    const Helper = await load();
    await show(Helper, 'active');
    focusElsewhere();
    await show(Helper, 'inactive');
    expect(document.activeElement, 'value changed while mounted').toBe(heading);
    focusElsewhere();
    await show(Helper, 'inactive');
    expect(document.activeElement, 'same value: no move').toBe(other);
  });

  it('unmount clears the previous value: a new instance whose first value differs from the old instance last value does not move focus (nav away and back)', async () => {
    const Helper = await load();
    await show(Helper, 'active');
    await show(Helper, 'inactive'); // ?show=inactive, still mounted
    await act(async () => root.unmount()); // nav to another page (Staff)
    root = createRoot(container);
    focusElsewhere();
    await show(Helper, 'active'); // nav "Centers" → bare path: a first load of a new instance
    expect(document.activeElement, 'a first load after an unmount never moves focus').toBe(other);
  });

  it('no state shared between instances: a second, separately mounted instance with the same scope does not react to the first one', async () => {
    const Helper = await load();
    await show(Helper, 'T-1');
    const box = document.createElement('div');
    document.body.appendChild(box);
    const second = createRoot(box);
    try {
      focusElsewhere();
      await show(Helper, 'T', second);
      expect(document.activeElement, 'a new instance compares only with its own mount value').toBe(other);
    } finally {
      await act(async () => second.unmount());
    }
  });
});
