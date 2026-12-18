# Maint: menu a11y TAB-order test follows inactive items
Branch: `maint/menu-a11y-inactive` (from main 1925c73) · Owner decision: option B, owner chat 18 Dec 21:12 IST ("fix the test now") · Status: test change pushed, awaiting PR CI + staging regression re-run

## Why
Staging regression 50314921472 failed only `apps/web/e2e/menu-a11y.spec.ts:84` UX-AC-B16 (N, hosted, center admin at E2E Center): "TAB stop 14 of 35: Add tea temperature … Received: inactive". During the manual checklist the owner added two tea flavors at the staging E2E Center and deactivated them. Menu items are never deleted (D-66), so the page correctly shows "Inactive tea flavors" with Rename + Reactivate buttons in the TAB order (ux-08b §2a 5, §2b, UX-AC-B16). The test's `expectedStops()` was built from the placeholder menu only and assumed no inactive items. The product is correct; the test assumption was wrong for any hosted environment where an admin has used the menu.

## Change (test only; owner-approved change to an existing test)
- `expectedStops(inactive)` appends, per section after the active rows, each inactive row's `Rename {name}` → `Reactivate {name}` exactly as UX-AC-B16 orders them ("… → Deactivate → each inactive row's Rename → Reactivate, then the next section").
- Inactive names are read from the page's own `menu-inactive-{kind}` list (page order; the A→Z sort is pinned by `lib/menu-editor.test.ts`), not hard-coded; the TAB walk then proves each row's buttons carry that name.
- Unchanged: the active-row stops (placeholder, pinned), focus ring on every stop, the Audit log link last. With no inactive items the expected list is identical to before (35 stops).

## Scan of the other N menu tests (same assumption?)
- `menu.spec.ts` N cases (B1/B3/AC-B15, B9, AC-B18 ×2, PA B1/B2): assert active lists, notice, footer, audit select only; no "no inactive items" assertion. No change.
- `menu-a11y.spec.ts` N cases: B16 sizes (inactive buttons must also be ≥ 48 px: correct rule), B17 (○ glyph aria-hidden: correct rule), B18 axe, B19 widths, B13 offline (Reactivate must be aria-disabled offline: correct rule), dialog cases (Ginger/Add triggers only). No change.

## Files
- `apps/web/e2e/menu-a11y.spec.ts`
- `sdlc/maint/menu-a11y-inactive/plan.md`

## Proof
PR CI green (web e2e runs this on the ephemeral stack with no inactive items, so it proves "identical to today") + staging `regression.yml` re-run green (proves the inactive case). No source change, so no builder step and no red run: this is a test correction, not a test-first step.

## Session log
### 2026-12-18 · tester
- Read: CLAUDE.md, architecture.md, ux-08b.md §2a/§2b/UX-AC-B16, `menu-a11y.spec.ts`, `menu.spec.ts`, `test-utils/menu.ts`, `MenuEditor.tsx` (read only).
- Produced: the test change above; lint 0, typecheck 0; `playwright --list` parses.
- State: pushed, draft PR open; CI result in the handoff to the coordinator.
- Assumptions: [Certain] ux-08b defines Reactivate's TAB position (UX-AC-B16). [Likely] the staging E2E Center's active menu is still the placeholder (the failure came at stop 14, after all 12 tea flavor stops matched). [Uncertain] owner-entered inactive labels contain no lower-case "ginger"/"strawberry" (menu.spec.ts l.115 code check; it passed on 50314921472).
- Next: coordinator → owner: merge after green PR CI; dispatch staging regression re-run.
