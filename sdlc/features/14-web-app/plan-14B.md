# Plan: Wellness Pass in the browser — feature 14, milestone 14-B (staff flow on web)
Spec: ./spec.md (approved 23 Dec; "14-A / 14-B split" l.871–875, OD-5 decided 23 Dec 21:50 IST: counter device = **laptop**) · UX: ./ux.md §0, §2, §4, §6 (§4 is a tablet-era delta; re-checked for the laptop in B1) · 14-A plan: ./plan.md (rulings R1–R17, W-1..W-6, lessons L-1..L-10 apply unchanged) · Release: R1.1 · Status: **approved 24 Dec 13:54 IST (owner: "start 14B in parallel"; owner default, standing instruction 22 Dec 23:09), architect-reviewed 24 Dec** (DC-1..DC-8 ruled as R18–R30 below; rows marked "(R2x)" were amended by the architect; not committed)
Owner decision 24 Dec 07:13 IST: **fast-lane batching for the low-risk screen steps, to finish as early as possible.** This plan therefore has one screen batch (B2), and keeps as singles only what CLAUDE.md forbids batching.
Inputs read: spec.md (14-B split, files hint, §6.3 idle, §6.8 wake, T6/T9 parity maps), ux.md, plan.md (14-A steps, rulings, Deviations, AC map 14-B), 11's staff screens on `/home/claude/wp-11` at **e002c19** (`feat/11-queue-workflow`, B9 review fixes; B9–B12 open). Line numbers below are from e002c19 [Certain for that commit]. They may move by the time 11-B merges, so the tester re-reads them at B0.

## Preconditions and locks
- **Start gate (merge order 11-A → 14-A → 11-B → 14-B):** 14-A merged (plan.md S20) and its S21 dev proof PASS; 11-B merged (11 plan B10) and its post-merge proof read (11 B11, by dispatch per owner 23 Dec 12:01). [Certain: roadmap merge order]
- **Branch:** `feat/14-web-app-b`, from main after both merges. It contains `14-web-app`, so the active feature folder is unchanged (CLAUDE.md). It gets its own draft PR. 14-A's branch is closed at merge.
- **Locks:** none needed. No migration, no SQL. `architecture.md` changes only if a B1 ruling changes D-71's text. The expected answer is that it does not: every recommendation below stays inside W-1..W-6 and spec §3.12. If one does change D-71, that edit needs the architecture lock, so the orchestrator asks for it on main before B1 closes. [Likely: none needed]
- **Pre-work allowed before the gate:** the tester may draft B2–B4 specs against 11's head (wp-11), but must not push them before B0. The designer and architect may run B1 as soon as 11-B's screens are frozen (11 B9 PASS).

## Scope
In scope: the staff screens on web, centred in the 600 px column and used at laptop width with keyboard and mouse/trackpad first:
- Queue: Refresh and Sign out on web, tab bar and My queue/All keyboard, hidden tab lists kept out of the Tab order, decorative glyphs hidden, page titles.
- Centre chooser: keyboard radios and glyphs.
- Sheets (cancel, guest, takeover, More) checked as dialogs.
- Not served: Refresh and title.
- Idle sign-out on the Queue, and in-flight queue actions never cut by it (14-A P-10; by construction plus `click` as input, R26; no `holdIdle`).
- Staff parity Playwright specs, including all 11-B flows and the tap counts.
- The laptop check rows in the R1.1 release checklist (proposal; the release record is not edited here).

Out of scope:
- Any SQL, migration, Edge Function, `console-admin`, `packages/**`, CI workflow (`ci.yml`, `deploy.yml`, `regression.yml`, `android-e2e.yml`), `app.json`/`app.config.ts`/`package.json`/lockfile, `metro.config.js`, `eas.json`, native folders.
- `apps/web/**` source; the TV; the console.
- Keyboard shortcuts for queue actions (ux §4: none in R1.1); vibration on web (ux §4: none).
- A tablet redesign; a laptop layout beyond the 600 px column (ux §0.2); Screen Wake Lock (DC-1 recommends none).
- `sdlc/releases/R1.1.md` (B9 proposes its rows; the orchestrator applies them).

**Hard limits (the verifier checks every diff):** 14-A's hard limits (plan.md l.10–20) apply unchanged. In addition:
- Shared native files are edited **only** as their row in "Files that change" says (W-1..W-6). Any other line is `Blocked - needs planner` (files) or `Blocked - needs architect` (a W-rule question).
- The 11 jest suites (`apps/mobile/src/components/queue/*.test.tsx`, `StaffHome`/`StaffCenterChooser`/`HomeScreen`/`ConnectionStatusLine` suites, `lib/queue.test.ts`, `lib/useQueueAction.test.ts`, `lib/useStaffQueue.test.ts`) stay **unedited** and green. They run as native, so they are the Android proof (W-6).
- `apps/web/e2e/web-app/playwright.config.ts` is not edited. The laptop width comes from the existing `web-app-desktop` project plus a per-describe `test.use({ viewport })` (P-B4).
- Writes only through pool staff/members (`+91 90000 6xxxx–9xxxx`) at throwaway centres `e2e-tmp-<runId>-<n>` (spec §T9 l.815, 11 `docs/test-data.md` pool staff). Never a fixture wallet. Never staging/prod.

**Step loop:** D-44 fast lane exactly as plan.md l.22. CI jobs read for red: `unit` (jt/st) and `web-app e2e` (pw-web). Every code step ends with `pnpm lint && pnpm typecheck && pnpm test && pnpm build` locally. L-1 (exact-set sweep before each `test:` commit), L-3, L-6, L-8, L-9 and L-10 bind as in 14-A.

## Open design calls (named; **all ruled 24 Dec by the architect, see "Architect rulings R18–R30"**; the table below is the planner's original recommendation, kept for the record; where a ruling differs, the ruling wins)
Each call has a recommended answer, which the B2–B4 steps below assume. If a ruling differs, the planner amends this file in B1 (`plan:`) before the tester starts. (Architect 24 Dec: done here; differences: DC-2 exact contract incl. Space, DC-5 no observer, DC-6 file split, DC-7 option (a) not (b), DC-8 no `holdIdle`; plus R20 for the centre chooser.)
| # | Call | Owner of the call | Recommendation (assumed below) | Why it is open |
|---|---|---|---|---|
| DC-1 | Screen wake on the counter laptop (spec §6.8) | designer | **No Wake Lock in R1.1.** The release checklist sets the laptop's power plan (display/sleep off while plugged in) as a set-up step. | Spec §6.8 left it to 14-B. A laptop has OS power settings, which a tablet does not. Hidden → polling paused is correct (D-57). |
| DC-2 | Counter tab bar keyboard (ux §0.3: `tablist`, Left/Right move, Enter/Space select) | architect | New `webTabProps(o: { groupId: string; index: number; selectedIndex: number; count: number; onSelect: (i: number) => void })` in `lib/webProps` (native frozen `{}`; web `{ tabIndex, dataSet: { wpTab }, 'aria-selected': index === selectedIndex, onKeyDown }`, Left/Right only, wrap-around, then focus the new tab in `requestAnimationFrame`, same shape as `webRadioProps`). Cost: aligned edit of the export-name pin `web-app-source.test.ts` l.154 (+`webTabProps`), needs an owner-default ruling (L-1). | RNW maps `accessibilityState.selected` → `aria-selected` [Likely, as R15 found for `checked` the opposite; the architect verifies], but there is no arrow-key handling, and `webRadioProps` returns `aria-checked`, which is wrong on a tab. |
| DC-3 | Where Refresh and Sign out go in the Queue header at 600 px (ux §4: Add guest, Change, Refresh, Sign out, More; wrap before shrinking below 48 px) | designer + architect | **A second header row, web only:** new `components/web/WebQueueBar.tsx` (native `null`) / `.web.tsx`, placed directly after the header `</View>` (QueueScreen l.1217). It holds "Refresh" (B2) and "Sign out" (B4), right-aligned, ≥ 48 px. The existing header and its style stay untouched (W-1). Laptop budget (designer restates ux §4 for 1366 × 768 at 100 % zoom): header + bar + status line + filter + heading + tab bar ≤ 50 % of the viewport height. | Changing `s.header` to `flexWrap` would alter Android layout (W-rules forbid style changes in shared files). |
| DC-4 | How the Queue's Sign out reaches the solicited sign-out path | architect | QueueScreen `Props` gains optional `onSignOut?: () => void`. StaffHome passes its existing `onSignOut`, which comes from `index.tsx` `signOut` (l.97–103, "not read as unsolicited"). QueueScreen passes it on only to `<WebQueueBar>`. Native renders nothing new. | Calling `signOutLocal` directly from the bar would trip index.tsx's unsolicited-`SIGNED_OUT` rule ("Your access changed"). |
| DC-5 | Hidden counter lists remain in the DOM with `opacity: 0` (QueueScreen l.1117–1123, l.1151–1157), so Tab reaches invisible buttons on web (breaks UX-AC-W2 "every focused element is fully visible") | architect | New `webInertProps(hidden: boolean)` in `lib/webProps` (native frozen `{}`; web `hidden ? { 'aria-hidden': true, dataSet: { wpInert: '1' } } : {}`). `installWebPlatform()` adds one `MutationObserver` that mirrors `data-wp-inert="1"` to the `inert` attribute (Chromium ≥ 102, Safari ≥ 15.5). One spread on each of the two list containers. Cost: the same l.154 aligned edit as DC-2. | RNW drops `accessibilityElementsHidden`/`importantForAccessibility` (R12 finding), and `inert` is not an RNW prop [Uncertain: the architect verifies whether RNW 0.21.4 forwards `inert`; if it does, no observer is needed]. |
| DC-6 | Decorative glyphs hidden only by `importantForAccessibility="no"` (not `accessibilityElementsHidden`), so the R12 rule test does not see them | architect | **R12 extended for 14-B files:** spread `{...webHiddenProps()}` on every glyph Text with `importantForAccessibility="no"` in the 14-B file list too (sites in "Files that change"). The tester adds a second per-element rule `R12B_FILES` (append-only new test). The `StaffCenterChooser` radio dot View (l.96) is included. | Spec §3.12 named only `accessibilityElementsHidden`. The UX intent (ux W4, designer S11 ruling) covers every glyph. |
| DC-7 | Page titles "Queue · Wellness Pass" / home "Wellness Pass" for the in-place staff branch (ux §0.9). R11 allows `useWebTitle` only in route screens, and `index.tsx` writes "Wellness Pass" as the parent, after any child. | architect | `index.tsx` keeps its R11 line unchanged. `StaffHome.tsx` gets no title. **QueueScreen calls nothing.** Instead `index.tsx`'s exact line becomes `useWebTitle(userId ? webHomeTitle : null)`, where `webHomeTitle` is a `useState` in index set by a callback prop `onWebTitle?: (t: string) => void` passed through HomeScreen → StaffHome, which reports `'Queue · Wellness Pass'` while the Queue shows and `'Wellness Pass'` otherwise. **Alternative (b), simpler, also acceptable:** R11 is amended so `QueueScreen` may call `useWebTitle('Queue · Wellness Pass')`, and index passes `null` in staff mode while the Queue shows. The architect picks one; the plan assumes (b) because it touches fewer files (see B2 rows). | Parent effects run after child effects, so a child title is overwritten (R11 analysis). |
| DC-8 | Where `holdIdle` wraps in-flight queue actions (ux §2 "An in-flight queue action finishes first"; P-10) | architect | `lib/webPlatform.ts` (native) exports `holdIdle(): () => void` returning a shared no-op; `.web.ts` increments a hold count and returns a once-only release that decrements it. When it reaches 0 past the deadline, it signs out at once. `lib/queue.ts` `invokeQueueAction` (l.99) wraps its body in `const release = holdIdle(); try { … } finally { release(); }`. This is the single choke point: `useQueueAction` l.62 is its only caller [Certain: grep on e002c19]. | It is a session behaviour change, so it goes in single step B4. It touches an 11 lib file. |

## Architect rulings R18–R30 (24 Dec 2026; B1 design calls)
Basis: architecture.md D-71 (a)–(h), plan.md W-1..W-6 and R1–R17, spec §3.12/§3.13/§6.3, ux §0/§2/§4, OD-5 (laptop). react-native-web (RNW) facts were read in `node_modules/.pnpm/react-native-web@0.21.4_react-dom@19.3.0_react@19.3.0__react@19.3.0/node_modules/react-native-web/dist` [Certain for 0.21.4]; 11-B source facts at wp-11 e002c19 [Certain for that commit; B0 re-reads]. Every ruling stays inside W-1..W-6 and D-71; **none changes D-71's decision text**, so no architecture lock action is needed before B2. "Owner default" = standing instruction 22 Dec 23:09 (no new security or privacy risk, no test weakened). Rulings that need the owner are marked **owner**.

**RNW 0.21.4 facts used below (verified):**
- F-a `createDOMProps` passes `aria-selected` (or `accessibilitySelected`) to the DOM; it never reads `accessibilityState` (no `accessibilityState` in `modules/createDOMProps/index.js`), so `accessibilityState={{ selected }}` gives **no** `aria-selected` on web.
- F-b `Pressable` sets `tabIndex` 0 by default and honours an explicit `tabIndex` (`exports/Pressable/index.js` l.118–122); it composes `onKeyDown`: its press handler first, then ours (l.111–115).
- F-c `PressResponder.isValidKeyPress` (`modules/usePressEvents/PressResponder.js` l.66–71): **Enter** presses any Pressable; **Space** presses only `role="button"` or a `<button>`. So Space does nothing on `role="tab"` or `role="radio"` today.
- F-d `inert` is in `forwardedProps.accessibilityProps` (`modules/forwardedProps/index.js` l.58), forwarded by `View`, and not in `createDOMProps`' excluded list, so it reaches the DOM; React DOM 19.3 treats `inert` as a boolean attribute (`react-dom-client.production.js` l.14574). **RNW forwards `inert`; no MutationObserver is needed.**
- F-e `accessible` and `importantForAccessibility`/`accessibilityElementsHidden` are dropped on web (R12); the `accessible` tablist/radiogroup Views therefore add no tab stop.

- **R18 (DC-1) No Screen Wake Lock in R1.1 — owner default.** A hidden or sleeping page pauses polling and reads once on return (D-57, D-71 amendment); the counter laptop's power plan is a set-up step (release row 1). No code, no test. Revisit only if the staging laptop check shows the display sleeping during service.
- **R19 (DC-2) Counter tab bar keyboard: new `webTabProps` — owner default for the l.154 aligned edit.**
  - Contract (web): `webTabProps(o: { groupId: string; index: number; selectedIndex: number; count: number; onSelect: (i: number) => void }): { tabIndex: 0 | -1; 'aria-selected': boolean; dataSet: { wpTab: string }; onKeyDown: (e) => void }`. `tabIndex` = 0 for `index === (selectedIndex < 0 ? 0 : selectedIndex)`, else −1. `'aria-selected'` = `index === selectedIndex` (F-a). `dataSet.wpTab` = `` `${groupId}:${index}` ``. `onKeyDown` (key = `e.nativeEvent?.key ?? e.key`): **ArrowLeft** → `i = (index − 1 + count) % count`, **ArrowRight** → `i = (index + 1) % count`; then `preventDefault()`, `onSelect(i)` (automatic activation: switching counters is a local view change), and in `requestAnimationFrame` focus `[data-wp-tab="${groupId}:${i}"]`. **Space** (`' '` or `'Spacebar'`) → `preventDefault()` (no page scroll) and `onSelect(index)` (F-c: RNW does not press a tab on Space). **Enter is not handled** (RNW already presses on Enter, F-c; handling it too would select twice). Any other key untouched (Tab leaves the bar; Up/Down scroll the page). Native `webProps.ts`: returns the shared frozen `{}`. A private helper shared with `webRadioProps` is allowed; the exported shapes are exact.
  - `CounterTabBar.tsx` exact (the plan row's "array the file already maps over" is wrong: the file renders three `<Tab>` elements by hand, and the `Pressable` is inside the local `Tab` component, as `ChoiceTile` was in R16): `useId` added to a `react` import (merged with `useContext`); one module constant `const TABS: readonly CounterTab[] = ['tea', 'shake', 'postserve'];` after the `CounterTab` type; in `CounterTabBar` `const groupId = useId();` and `const selectedIndex = TABS.indexOf(selected);` after `bottomInset`; each of the three `<Tab>` gets `tab={{ groupId, index: <0|1|2>, selectedIndex, count: 3, onSelect: (j) => onSelect(TABS[j]) }}`; `Tab` gets a required prop `tab: Parameters<typeof webTabProps>[0]` and spreads `{...webTabProps(tab)}` on its `Pressable`; one import line for `webTabProps`. `accessibilityState={{ selected }}` stays (Android). Nothing else.
  - Keyboard activation count for a counter switch = 1 key (arrow), matching Maestro's 1 tap.
- **R20 (new; plan row correction) Radio groups in 14-B.**
  - `QueueFilter.tsx` (select-on-arrow is right: the filter is a local view toggle): `import { useId } from 'react';` (new import line; the file imports nothing from `react` today); in `QueueFilter` `const groupId = useId();` and `const selectedIndex = SEGMENTS.findIndex((x) => x.value === value);`; `SEGMENTS.map((seg, i) => …)`; each `Pressable` spreads `{...webRadioProps({ groupId, index: i, selectedIndex, count: SEGMENTS.length, onSelect: (j) => { if (SEGMENTS[j].value !== value) onChange(SEGMENTS[j].value); } })}`. Web gets `aria-checked` (R15).
  - `StaffCenterChooser.tsx`: a row's `onPress` **commits** (`onChoose` stores the centre and opens its Queue or closes the Change modal), so select-on-arrow would open the wrong centre's Queue. Rows spread `{...webRadioProps({ groupId, index: i, selectedIndex, count: sorted.length, onSelect: () => undefined })}` with `const groupId = useId();` before `const sorted`, `const selectedIndex = sorted.findIndex((c) => c.id === selectedId);` after it, and `sorted.map((c, i) => …)`: on web arrows **move focus only**, Enter or a click commits (F-c), `aria-checked` marks the current centre in the Change variant and none on a first choice (axe needs `aria-checked` on `role="radio"`; F-a means it is absent today). No new export; `webRadioProps` unchanged (S12-pinned). Space does not commit (F-c; a commit needs Enter or a click, same as a link list).
- **R21 (DC-3) Refresh and Sign out in a native-null second header row — as recommended.** `components/web/WebQueueBar.tsx` (native `null`) / `.web.tsx`, placed directly after the header `</View>` (QueueScreen l.1217 at e002c19); `s.header` untouched (W-1). Laptop budget for the tester now (the designer's ux §4 restatement follows, not gating): viewport 1366 × 768 CSS px at 100 % zoom (Playwright `LAPTOP`), header + bar + status line + filter + list heading + tab bar ≤ 384 px; the 600 px column centred; tab bar inside the column at the viewport bottom.
- **R22 (DC-4) Queue Sign out → index's solicited path — as recommended, in single step B4.** `QueueScreen` `Props` + `onSignOut?: () => void`, passed only to `<WebQueueBar onSignOut={onSignOut} />`; `StaffHome` passes its own `onSignOut` prop (which comes from `index.tsx` `signOut`, l.110 at the 14 head, "not read as unsolicited"). Never call `signOutLocal` from the bar. The More sheet's existing Sign out stays (Android, unchanged).
- **R23 (DC-5) Hidden counter lists: `webInertProps(hidden)` = `{ inert: true }` — owner default for the l.154 aligned edit.** Web: `hidden ? INERT : EMPTY`, both module-level frozen (`INERT = Object.freeze({ inert: true })`, `EMPTY = Object.freeze({})`); native: the shared frozen `{}`. **No `aria-hidden`** (inert already removes the subtree from the accessibility tree; `aria-hidden` on a subtree that is still focusable in a browser without `inert` is an axe `aria-hidden-focus` failure). **No MutationObserver** and no `webPlatform.web.ts` change in B2 (F-d). QueueScreen exact: `{...webInertProps(!visible)}` appended to the opening tag of the two list containers (l.1117 and l.1151 at e002c19; the argument is textually the same expression as their `accessibilityElementsHidden`). Browser floor: `inert` is in Chromium ≥ 102, Safari ≥ 15.5, Firefox ≥ 112; an older browser keeps today's behaviour (focusable hidden list), not a break [Certain for the listed engines].
- **R24 (DC-6) Glyph rule for 14-B files — owner default (append-only tests).**
  - The existing R12 matcher hits **any** `accessibilityElementsHidden` attribute, including `={!visible}`. QueueScreen's only such sites are the two list containers, where `webHiddenProps()` would hide the visible list too. So **QueueScreen is not added to `R12_FILES`.**
  - `R12_FILES` append (files with a static `accessibilityElementsHidden`): B2 `components/StaffCenterChooser.tsx`, `components/queue/QueueOrderCard.tsx`, `components/queue/TakeOverSheet.tsx`, `components/queue/GuestVisitSheet.tsx`, `components/ConnectionStatusLine.tsx`, `components/HomeScreen.tsx`; B3 `components/queue/CancelSheet.tsx`.
  - New `R12B_FILES` rule (append-only new test): every opening element whose `importantForAccessibility` is the **string literal** `"no"` spreads `webHiddenProps()` (expressions such as `{visible ? 'auto' : 'no-hide-descendants'}` are not matched). B2 files: `components/queue/QueueScreen.tsx`, `components/StaffCenterChooser.tsx`, `components/queue/QueueOrderCard.tsx`, `components/queue/GuestTag.tsx`; B3: `components/queue/NotServedScreen.tsx`. An element that is in both rules carries one spread.
  - New `R-INERT` rule (append-only new test): in `QueueScreen.tsx` every opening element with a non-literal `accessibilityElementsHidden={<expr>}` spreads `webInertProps(<expr>)` with the same expression text; non-vacuity ≥ 2 sites.
  - New list check (append-only, own constant; `WEB_ONLY_ARIA` itself is not edited): no inline `aria-selected=` or `inert=` in non-`.web` files under `components/` and `app/`.
  - Guard: an R12B site whose subtree contains a focusable element (a `Pressable` or `TextInput`) → `Blocked - needs architect` (none at e002c19: all sites are glyph `Text`s, an `ActivityIndicator` and the chooser's radio-dot `View`).
- **R25 (DC-7) Page titles: option (a), index stays the only title writer (R11 unchanged).** Option (b) needed an R11 amendment and touched one more file; (a) does not.
  - `app/index.tsx` exact: `const [webHomeTitle, setWebHomeTitle] = useState('Wellness Pass');` with the other state; the R11 line (l.80 at the 14 head) becomes `useWebTitle(userId ? webHomeTitle : null);`; `<HomeScreen … onWebTitle={IS_WEB ? setWebHomeTitle : undefined} />` (W-3 form; `IS_WEB` import line from `../lib/webCaps`). Native passes `undefined`, so native renders exactly as today.
  - `HomeScreen.tsx`: `Props` + `onWebTitle?: (t: string) => void`, passed as `onWebTitle={onWebTitle}` to `<StaffHome>` only.
  - `StaffHome.tsx`: `Props` + `onWebTitle?: (t: string) => void`; before the first early return: `const queueShown = !(needsChoice || centers.length === 0) && current != null;` and `useEffect(() => { onWebTitle?.(queueShown ? 'Queue · Wellness Pass' : 'Wellness Pass'); return () => onWebTitle?.('Wellness Pass'); }, [queueShown, onWebTitle]);` (the cleanup restores the home title when StaffHome unmounts: Member view, sign-out). Sheets and the Change modal do not change the title (they are dialogs). `QueueScreen` calls no title hook.
  - Not served keeps its route title (`app/queue/not-served.tsx`, R11); back on `/` index's `useFocusEffect` re-applies `webHomeTitle`.
- **R26 (DC-8) No `holdIdle`; a bare `click` counts as input — owner default; stays in single step B4 (session).**
  - Why the hold is not needed: every queue action is started by a user activation (all `actions.send`/`retry` callers at e002c19 are button handlers: QueueScreen l.475/482, QueueOrderCard l.239–240, CancelSheet, GuestVisitSheet, TakeOverSheet, VisitStatusScreen), and that activation is idle input, which restarts the 30-min clock; `invokeQueueAction` settles within `QUEUE_ACTION_TIMEOUT_MS` = 10 s (`packages/domain/src/queue.ts` l.112). Even with the 15 s storage-write throttle seen by another tab, the earliest sign-out is ≥ 29 min 45 s after the click. ux §2 "an in-flight queue action finishes first" therefore holds by construction.
  - Gap closed instead: a screen-reader activation can fire `click` without `pointerdown`. `installIdle()` adds `'click'` to its input event list (`['pointerdown', 'keydown', 'touchstart', 'click']`, same capture + passive options). One token in `webPlatform.web.ts`; native sibling unchanged.
  - Consequences: `lib/queue.ts` (an 11 file) is **not edited**; `holdIdle` and `queue-hold.test.ts` are dropped; `webPlatform.ts`/`.web.ts` get no new export.
- **[Vetoed by the owner 24 Dec: all three web-app projects kept, no `test.skip`; text below kept for the record.]** **R27 Staff flow specs run on `web-app-desktop` and `web-app-webkit` only — owner default (no test edited; owner may veto).** Each new `staff-*.spec.ts` starts with `test.skip(({}, info) => info.project.name === 'web-app-chromium', 'R27: Pixel 7 adds no counter coverage (OD-5 laptop)')`; no config edit. Staff cases appended to `a11y.spec.ts`/`polling.spec.ts` still run on all three projects (axe, 320 CSS px reflow and polling pause stay covered at phone width). **Coverage lost:** automated staff flows at phone width with touch emulation (Pixel 7, 412 CSS px, `hasTouch`, mobile Chromium UA), i.e. a staff member using a phone browser as the counter device; remaining cover: manual release rows (D-71 checklist "one Android phone in Chrome"; TalkBack row 6), the Android APK Maestro flows for the same screens, and the a11y/polling cases on Pixel. **Saving:** one of three serial (`workers: 1`) passes of every staff spec per `web-app e2e` run, ≈ 10–15 min per run over ≈ 6 runs [Uncertain: measured at B2], and less risk of the job-time target (risk 3).
- **R28 Loop savings (process, no rule change).** (1) B1 is satisfied by this section: the tester may write B2 tests as soon as B0 passes; the spec §3.14 and ux §4 copies (R30) are made when those files are free and do not gate B2. (2) Apply the `mobile-e2e` label before B4's **builder** push (after the tester's red run), so B4's green run is also the full suite incl. android e2e; B5 then becomes a verifier reading of that run (re-run only if main moved, L-6). (3) Start B6 (reviewer) on B4's head while its CI runs.
- **R29 Batching (owner decision 24 Dec 07:13).** W-STAFF = B2 stays one batch. **B3 and B4 stay single** (recommended): B3's tests drive the refund writers (`cancel` with `refund:true`, `refund`; CLAUDE.md "ledger/credit writes", I-5 precedent), B4 is a session control (Sign out, idle input). **owner option:** folding B3 into W-STAFF saves ≈ 1.5 h (one red run, one builder pass, one green run, one verifier pass); its source diff is only spreads, Refresh and a title, and the refund request is unchanged, but the rule as written covers it, so only the owner can waive it. Folding B4 is not recommended (it changes sign-out behaviour; 14-A kept S9/S10 single).
- **R30 Text that must change later (not edited now; orchestrator routes to the owning role when the files are free).**
  - spec.md: new §3.14 "14-B web rules" = R19–R26; §6.3 heading "Shared-tablet" → "Shared counter device" and the input list + `click` (R26); §6.8 "counter tablet" → "counter laptop", no wake lock (R18); T6 bullet "an in-flight queue action delays sign-out until it settles" (l.739) → "a bare `click` counts as input; a queue action therefore restarts the clock and settles (≤ 10 s) long before any sign-out" (R26); T10 L-1 list + `web-app-source.test.ts` l.154 for 14-B (R19/R23); 14-B split bullet "tablet checks on staging (Android Chrome tablet + iPad Safari)" → laptop + second engine (OD-5); R-8 "OD-5 device still undecided" → decided (laptop).
  - ux.md: §4 heading and landscape budget restated for the laptop (R21 numbers); §2 in-flight bullet kept, with "(by construction, R26)".
  - architecture.md (14 holds the architecture lock; one `arch:` commit at 14-B close-out): release checklist "from 14" sentence: "the staff queue flow on the pilot tablet's real browser … idle sign-out on a shared tablet" → "on the pilot counter laptop's browser (OD-5) … on the shared counter laptop"; D-71 accepted risks "a shared tablet stays signed in" → "a shared counter device". No decision text changes.

## Files that change
"mobile" = `apps/mobile/src/`. Line numbers are at wp-11 e002c19. Every R12/R12B spread is appended to the glyph's opening tag. Each file gains one import line `import { … } from '<rel>/lib/webProps';`, placed directly after its `lib/theme` import.

**Source (builder)**
| Path | New/Mod | Exact change | Step |
|---|---|---|---|
| `mobile/lib/webProps.ts` / `webProps.web.ts` | mod | + `webTabProps(o)` (R19) and `webInertProps(hidden)` (R23). Native returns the same frozen `{}`; web exactly as R19/R23. | B2 |
| ~~`mobile/lib/webPlatform.web.ts` DC-5 inert mirror~~ | — | **dropped (R23: RNW forwards `inert`)** | — |
| `mobile/lib/webPlatform.web.ts` | mod | (R26) `'click'` appended to the idle input event list in `installIdle()`; nothing else; no new export; native `webPlatform.ts` unchanged | B4 |
| ~~`mobile/lib/queue.ts`~~ | — | **dropped (R26: no `holdIdle`); `lib/queue.ts` is not edited by 14-B** | — |
| `mobile/components/web/WebQueueBar.tsx` / `.web.tsx` | new | `WebQueueBar({ onRefresh, onSignOut }: { onRefresh: () => void; onSignOut?: () => void })`. Native: `null`. Web (B2): a row, right-aligned, holding `<WebRefreshButton label="Refresh queue" onPress={onRefresh} />`. B4 adds a "Sign out" `Pressable` (`testID="queue-signout-button"`, role button, label "Sign out", ≥ 48 px, green text style as HomeScreen `signOut`) when `onSignOut` is given. | B2, B4 |
| `mobile/components/queue/QueueScreen.tsx` | mod | B2: import `WebQueueBar`; `<WebQueueBar onRefresh={() => void queue.refresh()} />` directly after the header `</View>` (l.1217); `{...webInertProps(!visible)}` on the two list containers (l.1117, l.1151; R23); R12B spreads on glyphs l.240, l.1224, l.1236, l.1348, l.1374 (R24). **No title hook (R25).** B4: `Props` + `onSignOut?: () => void`, passed as `onSignOut={onSignOut}` to `WebQueueBar` (R22). Nothing else. | B2, B4 |
| `mobile/components/queue/CounterTabBar.tsx` | mod | exactly R19: `useId` in the `react` import, `TABS` constant, `groupId`/`selectedIndex` lines, `tab={…}` on the three `<Tab>`, `Tab` prop `tab` + `{...webTabProps(tab)}` on its `Pressable`, one `webProps` import line | B2 |
| `mobile/components/queue/QueueFilter.tsx` | mod | exactly R20: `import { useId } from 'react';`, `groupId`/`selectedIndex` lines, `map((seg, i) …)`, `{...webRadioProps({ … })}` on the `Pressable` (R15 gives `aria-checked`) | B2 |
| `mobile/components/StaffCenterChooser.tsx` | mod | exactly R20 (focus-only `onSelect: () => undefined`, `useId`, `selectedIndex`, `map((c, i) …)`); R12 "i" l.75; R12B radio dot View l.96 (R24) | B2 |
| `mobile/components/queue/QueueOrderCard.tsx` | mod | R12 l.333; R12B l.290, l.358, l.371, l.719 | B2 |
| `mobile/components/queue/TakeOverSheet.tsx` | mod | R12 l.184 | B2 |
| `mobile/components/queue/GuestVisitSheet.tsx` | mod | R12 `ActivityIndicator` l.489 (its `ChoiceGroup`s already carry S12's keyboard, R16) | B2 |
| `mobile/components/queue/GuestTag.tsx` | mod | R12B l.11 | B2 |
| `mobile/components/ConnectionStatusLine.tsx` | mod | R12 l.37, l.55 | B2 |
| `mobile/components/HomeScreen.tsx` | mod | R12 "i" l.137 (14-A carry-forward, plan.md l.1065/1074). Keep 14-A's `WebRefreshButton` line (S11 deviation) through any 11-B merge. | B2 |
| `mobile/app/index.tsx` | mod | exactly R25 (option (a)): `webHomeTitle` state line, the R11 line → `useWebTitle(userId ? webHomeTitle : null);`, `onWebTitle={IS_WEB ? setWebHomeTitle : undefined}` on `<HomeScreen>`, one `IS_WEB` import line | B2 |
| `mobile/components/HomeScreen.tsx`, `StaffHome.tsx` | mod | exactly R25: `onWebTitle?` prop (HomeScreen passes it to `<StaffHome>` only; StaffHome: `queueShown` line + the one `useEffect` with cleanup, before the first early return) | B2 |
| `mobile/components/StaffHome.tsx` | mod | B4: `onSignOut={onSignOut}` on `<QueueScreen>` (DC-4) | B4 |
| `mobile/components/queue/CancelSheet.tsx` | mod | R12 l.289, l.306 (no other change; request path untouched) | B3 |
| `mobile/components/queue/NotServedScreen.tsx` | mod | import `WebRefreshButton`; `<WebRefreshButton label="Refresh list" onPress={() => void onPullRefresh()} />` as the last child of the header row that holds Back (l.180–187); R12B l.210, l.297, l.332, l.352 | B3 |
| `mobile/app/queue/not-served.tsx` | mod | `useWebTitle('Not served · Wellness Pass')`, called unconditionally (route file, R11) | B3 |

**Tests (tester)**
| Path | New/Mod | Covers | Step |
|---|---|---|---|
| `mobile/lib/webProps.test.ts`, `webProps.web.test.ts` | mod (cases appended) | DC-2/DC-5 helper values; native frozen `{}` identity | B2 |
| `scripts/tests/web-app-source.test.ts` | **mod l.154 (aligned edit; owner default, R19/R23):** export list = exactly `['webHeadingProps', 'webHiddenProps', 'webInertProps', 'webRadioProps', 'webSubmitProps', 'webTabProps', 'webTextInputProps']`; append-only (R24): `R12_FILES` + the exact R24 list (QueueScreen **not** added), new `R12B_FILES` rule (string literal `"no"` only), new `R-INERT` rule (QueueScreen), new own-constant check: no inline `aria-selected=`/`inert=` in non-`.web` files | W-rules, R12/R12B/R-INERT | B2 (B3 appends `CancelSheet` to R12, `NotServedScreen` to R12B) |
| `mobile/components/web/WebQueueBar.test.tsx` (native null), `WebQueueBar.web.test.tsx` | new | bar renders Refresh; Sign out only with `onSignOut` (B4 appends) | B2, B4 |
| `mobile/lib/webPlatform.web.test.ts` | mod (cases appended) | (R26) a bare `click` (no pointerdown) writes `wp_last_input_at` and is registered capture + passive; a click at 29 min defers the sign-out to click + 30 min. No B2 case (R23 dropped the mirror). | B4 |
| ~~`mobile/lib/queue-hold.test.ts`~~ | — | **dropped (R26)** | — |
| `apps/web/e2e/web-app/test-utils/staff.ts` | new | pool-staff sign-in, throwaway centre with a role, `checkInPoolMember`, click-count wrapper (`counted(page)`), Queue locators, laptop viewport constant `LAPTOP = { width: 1366, height: 768 }` | B2 |
| `apps/web/e2e/web-app/staff-signin.spec.ts` | new | `signin-staff`, `staff-center-chooser`, `staff-multi-center` parity; chooser radios by arrow keys; Change | B2 |
| `apps/web/e2e/web-app/staff-queue.spec.ts` | new | `staff-queue`, `staff-counter-switch`, `staff-fifo` parity; tab bar Left/Right + Enter/Space; My queue/All arrows; Refresh re-reads; title; tap counts = `maestro-taps.test.sh` totals; laptop layout | B2 |
| `apps/web/e2e/web-app/staff-post-serve.spec.ts` | new | Post-serve tab, staff Tea done, member Done with tea removes the row | B2 |
| `apps/web/e2e/web-app/staff-takeover.spec.ts` | new | `staff-takeover` parity: 2 clicks with confirm; sheet = dialog (focus title, Tab trapped, Esc keeps, focus returns) | B2 |
| `apps/web/e2e/web-app/staff-guest.spec.ts` | new | `staff-guest` parity incl. ice at a throwaway centre with ice; guest sheet as dialog; radios by keyboard | B2 |
| `apps/web/e2e/web-app/staff-member-view.spec.ts` | new | `staff-member-view`, `staff-checkin-member-view` (web: More → Member view → wallet; check-in via `/checkin/<slug>`) | B2 |
| `apps/web/e2e/web-app/staff-access.spec.ts` | new | `access-changed` parity: pool staff role revoked via admin-db while on the Queue → existing access-changed path, no crash | B2 |
| `apps/web/e2e/web-app/a11y.spec.ts`, `polling.spec.ts` | mod (cases appended; 14-A files) | axe on chooser, Queue (each tab), each sheet, Not served (B3); one h1; 48/56 px; reflow 320 CSS px on Queue; hidden lists not focusable; glyphs hidden; staff polling pause (AC-12) | B2, B3 |
| `apps/web/e2e/web-app/staff-cancel.spec.ts` | new | `staff-cancel-refund`, `staff-guest-cancel`, Not served refund | B3 |
| `apps/web/e2e/web-app/idle.spec.ts` | mod (cases appended) | Queue idle case; `queue-signout-button`; in-flight action defers sign-out | B4 |

## Steps
**Ordering:** B0 → B1 → B2 → B3 → B4 → B5 → B6 → B7 → B8 → B9. One step on CI at a time. While B2 is on CI, the tester drafts B3/B4 tests and pushes them only in their own step (L-8).

- [ ] **B0. Pre-flight** (trivial; orchestrator + tester).
  - Confirm the start gate: 14-A S20 merged, S21 PASS, 11-B B10 merged, 11 B11 read.
  - Branch `feat/14-web-app-b` from `origin/main`; draft PR with this plan linked.
  - Tester: re-read every line number in "Files that change" on the merged head and record the deltas in the handoff (the builder uses the handoff's numbers). Confirm `maestro-taps.test.sh` totals per flow (expected from 11 B7: staff-queue 8 = 7 staff + 1 switch; staff-takeover takeover = 2). Confirm the pool-staff helper names from 11 `docs/test-data.md`. Run the L-1 baseline sweep.
  - Any `Files that change` row whose target moved or vanished in 11-B → `Blocked - needs planner`.
  - Proof: handoff lists main SHA, BASE_14B, the line-number table and the tap totals.
  - Size 0.1.

- [ ] **B1. Design calls DC-1..DC-8** — **architect 24 Dec: ruled in "Architect rulings R18–R30"; B1 is reduced to the verifier check of those rulings and the later R30 doc copies, and does not gate B2's tests (R28).** Original text kept below: (trivial lane; designer `design:` for DC-1/DC-3 → ux.md §4 restated for the laptop; architect `arch:` → spec.md new §3.14 "14-B web rules" for DC-2..DC-8; planner `plan:` amends this file if any ruling differs from the recommendation; verifier check).
  - Owner-default items (standing instruction 22 Dec 23:09, no new security or privacy risk expected), logged as such:
    - the l.154 aligned edit (stricter, nothing weakened);
    - DC-1 "no wake lock".
  - Anything that raises a new risk goes to the owner.
  - Proof: spec §3.14 and ux §4 commits; this file's DC table marked "ruled" with the commit ids.
  - Out of scope: code, tests.
  - Size 0.3.

- [x] **B2. Staff screens on web** (batch **W-STAFF**; fast. One `test:` commit, one red run, one builder pass, one green run, one verifier pass).
  - **Interfaces:** as in "Files that change" for B2:
    - `webTabProps`, `webInertProps`, `WebQueueBar` (Refresh only);
    - QueueScreen B2 edits; CounterTabBar, QueueFilter, StaffCenterChooser keyboard;
    - R12/R12B spreads in QueueOrderCard, TakeOverSheet, GuestVisitSheet, GuestTag, ConnectionStatusLine, HomeScreen, StaffCenterChooser, QueueScreen;
    - DC-7 titles (R25: index, HomeScreen, StaffHome; no QueueScreen title);
    - ~~DC-5 inert mirror~~ (dropped, R23).
  - **Copy:** reused only. "Refresh" (ux §0.4, label "Refresh queue"); titles per ux §0.9. No new string.
  - **Tests first (one `test:` commit):**
    - jt: `webProps*.test.ts` appended (R19 `webTabProps` shape and keys incl. Space and "Enter not handled"; R23 `webInertProps` frozen `INERT`/`EMPTY` identity; native frozen `{}`); `WebQueueBar*.test.tsx` new.
    - st: `web-app-source.test.ts` l.154 aligned edit, R24 `R12_FILES` append, new `R12B_FILES` and `R-INERT` rules, own-constant no inline `aria-selected=`/`inert=`.
    - pw-web new: `staff-signin`, `staff-queue`, `staff-post-serve`, `staff-takeover`, `staff-guest`, `staff-member-view`, `staff-access` `.spec.ts`; `a11y.spec.ts` + `polling.spec.ts` staff cases appended. Chooser: arrows move focus only, Enter opens the Queue (R20); tabs: Left/Right select, Space selects, `aria-selected` (R19); hidden lists carry `inert` and take no focus (R23).
    - **Every staff spec is tagged `@desktop`**, so it runs on `web-app-desktop` (laptop first, OD-5) and `web-app-webkit`; ~~each `staff-*.spec.ts` skips `web-app-chromium` (R27)~~ (R27 vetoed by the owner 24 Dec: the staff specs also run on `web-app-chromium`); the appended `a11y`/`polling` staff cases run on all three projects.
    - A `test.describe('laptop', …)` in `staff-queue.spec.ts` uses `test.use({ viewport: LAPTOP })` and asserts:
      - the column is 600 px and centred;
      - the tab bar sits inside the column at the viewport bottom;
      - the DC-3 height budget holds;
      - no horizontal scroll at 100 % and at 200 % zoom (CSS 683 px width);
      - every queue action and tab is reachable by Tab/Enter/Space with a visible focus ring, and no focused element is hidden under the tab bar.
    - **Tap counts:** `counted(page)` wraps `click`/`press` between the same markers as `maestro-taps.test.sh`. Totals are asserted equal to B0's recorded values. Keyboard runs assert the same number of activations.
    - Tester lists testIDs. Expected: none new except those named. Existing `queue-add-guest`, `queue-notice`, `queue-card-line-*` and `web-refresh-button` are reused.
  - **Red (record per test, one line each):**
    - `unit`: missing exports/modules, R12/R12B rule failures.
    - `web-app e2e`: no Refresh on the Queue, wrong title, arrow keys inert on tabs/filter/chooser, focus reaches hidden lists, glyphs exposed, axe findings.
    - Parity cases that pass on arrival (expected: start/ready/served/takeover/guest flows, since 14-A's shims already run them) are recorded as "green on arrival", not as reds.
  - **Builder:** the B2 rows only, plus the listed testIDs.
  - **Proof:**
    - W-STAFF full green run, attempt 1.
    - Every 11 jest suite named in Hard limits green unedited.
    - `mobile-native-unchanged` green.
    - `build-output.spec.ts` budget ≤ 900 KB gz (record size).
    - Local `pnpm lint && pnpm typecheck && pnpm test && pnpm build`.
    - `web-app e2e` job time recorded (risk 3).
  - **Verifier (*mobile* + *web UI/e2e*):**
    - W-1..W-6 per diff: native files show only spreads, import lines, the `useId` lines, the `WebQueueBar` element, and exactly the R19/R20/R25 lines (CounterTabBar `TABS`/`tab`, QueueFilter and chooser `groupId`/`selectedIndex`/map index, index/HomeScreen/StaffHome title lines). No style, text or `Platform.OS` change. No inline `aria-*`/`tabIndex`/`inert`. `IS_WEB` only in `app/index.tsx` in the R25 form.
    - Copy exact vs ux; titles exact; testIDs ⊆ the tester list.
    - The only existing-assertion edit is l.154.
    - Writes only by pool staff/members at throwaway centres. No name, phone or token in titles or URLs (ux §0.11).
  - Size 1.4 (≈ 6 h elapsed; R23 drops the mirror, R27 drops one staff-spec pass per run; R27 vetoed by the owner 24 Dec, so that saving does not apply).

- [x] **B3. Not served, cancel and refund on web** (**single**: drives `queue-action` `cancel` with `refund:true` and `refund`, the ledger refund writers (D-55). Never batched, by the CLAUDE.md "ledger/credit writes" rule, I-5 precedent).
  - **Interfaces:**
    - `CancelSheet.tsx` R12 spreads only: the request body, idempotency handling and copy are unchanged.
    - `NotServedScreen.tsx` Refresh + R12B.
    - `app/queue/not-served.tsx` title.
  - **Tests first:**
    - pw-web new `staff-cancel.spec.ts` (`@desktop`):
      - cancel sheet as a dialog (focus title, Tab trapped, Esc = keep, focus returns to the card menu trigger);
      - reason picker by keyboard;
      - cancel + refund for a pool member at a throwaway centre → exactly one `refund` ledger row + notes + audit (admin-db read);
      - recovery: `page.route` lets the POST reach the server then aborts the response; the retry carries the same `idempotencyKey`; still exactly one refund;
      - request body keys byte-equal to the native contract;
      - guest cancel → no ledger row and refund not offered;
      - Not served: Refresh ("Refresh list") re-reads, title "Not served · Wellness Pass", refund from the list → one refund, second tap → `already_refunded` copy.
    - `a11y.spec.ts` appended (Not served, cancel sheet).
    - st `R12_FILES`/`R12B_FILES` append `CancelSheet`, `NotServedScreen`.
  - **Red:**
    - `web-app e2e`: Refresh missing, title wrong, glyphs exposed.
    - `unit`: R12/R12B rule.
    - Refund/cancel parity cases expected green on arrival (recorded).
  - **Builder:** the B3 rows.
  - **Proof:** full green run; `CancelSheet.test.tsx`, `NotServedScreen.test.tsx`, `useQueueAction.test.ts` green unedited.
  - **Verifier (*mobile* + ledger client):**
    - `CancelSheet.tsx` diff = spreads + one import.
    - No change in `lib/queue.ts`/`useQueueAction.ts` in this step.
    - Refunds only on pool members at throwaway centres; never a fixture wallet; no test reads or writes a ledger row except through the function and the read-only admin-db check.
  - Size 0.5 (≈ 2.5 h).

- [x] **B4. Queue Sign out, idle on the Queue, `click` as idle input** (**single**: PIN/auth/session). **Architect 24 Dec (R26): no `holdIdle`, no `queue.ts` edit, no `queue-hold.test.ts`; struck items below are dropped. R28: apply `mobile-e2e` before the builder push so this green run also serves B5.**
  - **Interfaces:**
    - ~~`holdIdle(): () => void`~~ → `installIdle()` input events + `'click'` (R26);
    - ~~`invokeQueueAction` try/finally~~;
    - `WebQueueBar` Sign out (`queue-signout-button`);
    - `QueueScreen` `onSignOut?`; `StaffHome` passes `onSignOut` (DC-4).
  - **Tests first:**
    - jt `webPlatform.web.test.ts` appended (R26): `click` registered capture + passive; a bare `click` writes `wp_last_input_at`; a click at 29 min → no sign-out at 30 min, sign-out at click + 30 min with reason `idle`. (Hold cases, the native `holdIdle` case and `queue-hold.test.ts` are dropped.)
    - jt `WebQueueBar.web.test.tsx` appended: Sign out only with `onSignOut`, calls it once.
    - pw-web `idle.spec.ts` appended (clock):
      - pool staff on the Queue: the 28-min dialog appears with focus on its title;
      - Stay signed in resets;
      - at 30 min: signed out with "You were signed out after 30 minutes without activity.";
      - `queue-signout-button` → Sign in with **no** info line (never "Your access changed"), auth key gone, back shows Sign in with no flash (W9), other tab follows;
      - in-flight case (R26, replaces the hold case): staff idle 29 min, then Start on a card (the `queue-action` answer delayed ≤ 10 s by `page.route`) → the state change is shown once and no sign-out happens before click + 30 min; then the sign-out with the idle line.
    - Tester lists testIDs: `queue-signout-button`.
  - **Red:**
    - `unit`: the bare-`click` cases (no listener).
    - `web-app e2e`: no `queue-signout-button`. (The in-flight e2e case is expected green on arrival: Playwright's click also sends `pointerdown`; recorded, not a red.)
  - **Builder:** the B4 rows + the testID.
  - **Proof:** full green run **incl. android e2e (label, R28)**; `lib/queue.test.ts`, `useQueueAction.test.ts`, `QueueScreen.test.tsx`, `StaffHome` suites green unedited; `mobile-native-unchanged` green.
  - **Verifier (*mobile* + session):**
    - `scope: 'local'` only; Sign out goes through index's solicited path.
    - `webPlatform.web.ts` diff = the one `'click'` token; `lib/queue.ts` and `useQueueAction.ts` untouched.
    - Member accounts never warn or sign out on idle; testIDs ⊆ list.
  - Size 0.4 (≈ 2 h + android in the same run).

- [x] **B5. Full suite + labelled Android run** (single). **R28: if B4's green run already carried the `mobile-e2e` label on the final head (main unchanged), B5 is the verifier's reading of that run, ≈ 0.5 h; otherwise as below.**
  - On the head after B4 (merge main first if it moved, L-6): label `mobile-e2e`; full PR suite green on **attempt 1**, including `web-app e2e` (Chromium, WebKit, desktop) and **android e2e (all flows)**.
  - One cold E2E APK build is expected (`src/**` fingerprint inputs changed); the verifier records `E2E APK: cache miss` as expected.
  - Verifier:
    - `git diff --name-only origin/main...HEAD` ⊆ "Files that change" + recorded deviations;
    - existing tests changed = l.154 only (+ append-only lists);
    - fills "Proof of done";
    - records the `web-app e2e` job time.
  - Size 0.4 (≈ 2 h incl. the cold APK).

- [x] **B6. Reviewer** (read-only, one pass over the whole 14-B diff, since the diff is small and UI-only).
  - Checks: W-rules in every shared file, Android output unchanged, DC rulings applied as written, idle/hold semantics, Sign out path, refund request unchanged, dialogs and focus, copy, tap counts, test edits = approved list.
  - No Important finding is a merge precondition. Findings → owning role through the normal loop.
  - Size 0.2.

- [x] **B7. Merge** (single; **pre-approved per fast track (5)**; Claude merges and reports right after).
  - Conditions (all required):
    - B5 green on the final head (attempt 1, incl. android e2e and web-app e2e);
    - verifier PASS; B6 has no open Important finding;
    - no existing test edited beyond the approved list;
    - no `regression.yml` run in flight;
    - outside 02:15–03:45 and 14:10–15:30 IST.
  - Any condition unmet → stop, ask the owner.
  - Merge commit (no squash/rebase), then watch `deploy.yml` on dev:
    - step 0 passes; `db push` no-op;
    - functions redeploy unchanged;
    - web app deploys to `wellnesspass-app-dev.vercel.app`;
    - EAS `dev` update published (JS changed, no new build).
  - Record the merge SHA and the deploy run id.
  - Size 0.1.

- [x] **B8. Post-merge proof: hand-dispatched dev regression** (trivial reading + verifier; owner 23 Dec 12:01: no nightly wait).
  - `gh workflow run regression.yml -f target=dev` on main (outside 02:15–03:45 IST). Read attempt 1:
    - web-app `@hosted` green; `@dev-write` staff cases green (if the tester tagged staff writes `@dev-write`; they run only on dev);
    - existing hosted suites, reconciliation parts 1–8 (part 8 still 0 mismatches after web staff actions) and timing gates unchanged vs the last green; `android e2e` green.
  - A hosted-only failure → owning role, fix forward.
  - Size 0.2.

- [x] **B9. 14-B close-out proposal** (trivial; planner drafts, orchestrator routes on main).
  - Roadmap row 14 → "shipped (dev, <date>, 14-A #<PR>, 14-B #<PR>)".
  - R1.1 release checklist rows for `sdlc/releases/R1.1.md` (OD-5 laptop, below).
  - Follow-ups: any DC deferred, WebKit-on-label fallback if the job time is over target.
  - Size 0.1.

### R1.1 release checklist rows proposed by 14-B (staging; owner; OD-5 laptop)
1. **Laptop set-up (DC-1):** the pilot counter laptop's power plan keeps the display and the system awake while plugged in. The browser is current Chrome (Edge also acceptable); the staging web-app URL is bookmarked; autofill offers no saved PIN (tap "Never").
2. **Laptop staff flow** at the laptop's native resolution and 100 % zoom, keyboard + trackpad, on the staging test centre:
   - sign in; centre chooser (arrow keys); Queue page title "Queue · Wellness Pass".
   - **Start, Ready, Served and Tea done = 1 click each, takeover = 2 (with confirm)** (metric 1), each also by Tab + Enter/Space with a visible focus ring.
   - Tab bar Left/Right; My queue/All arrows; Add guest (with and without ice); cancel + refund on a staging test member; Not served refund; Refresh.
   - No horizontal scroll at 100 % and 200 % zoom; no focused element hidden under the tab bar.
3. **Laptop session:** Sign out on the Queue → Sign in with an empty phone field; idle: leave the Queue untouched 28 min → "Still there?" → Stay; then 30 min → signed out with the idle line. Lid closed ≥ 1 min and reopened → one read on return, and the status line goes from Reconnecting to Live within interval + 1 s.
4. **Peak timing (laptop):** a staff Served click on the laptop → TV update ≤ interval + 1 s (5 samples, beside the 06 TV stopwatch).
5. **Second engine:** the same flow once in Safari on a Mac if one is available, else iPad Safari (WebKit kept per OD-5; spec R-8).
6. **TalkBack staff (UX-AC-W8):** one token Waiting → Preparing → Ready → Served on Android Chrome with TalkBack.
7. **Egress:** a laptop Queue tab left open 1 h at the default interval; the owner checks staging egress (spec R-11).

## Fast-lane batches (D-44)
- **W-STAFF = B2:** web-only props, a native-null bar, titles and keyboard on the staff read/action screens, and the parity specs. Low-risk: no request body, auth, session, ledger or CI change. Android is pinned by the unedited 11 jest suites, the W-rule tests and B5's Maestro run.
- **Single (never batched):** B3 (refund/cancel = ledger writes), B4 (session: sign-out, idle input), B5 (full suite), B7 (merge checkpoint). Owner option to fold B3 into W-STAFF: R29 (≈ 1.5 h; not assumed).
- **Trivial:** B0, B1, B6, B8, B9.

## Risks
| # | Risk | Impact | Mitigation | Rollback |
|---|---|---|---|---|
| 1 | 11-B slips or changes its screens after B9 review | B0/B1 wait; line numbers move | B0 re-reads lines; B1 only after 11 B9 PASS | n/a |
| 2 | DC rulings differ from the recommendations | B2 interfaces change | B1 amends this file before any `test:` commit | n/a |
| 3 | `web-app e2e` job time grows past target (staff specs × 3 projects, `@desktop`) [Uncertain] | PR target missed | time recorded at B2/B5; owner call: staff specs off `web-app-chromium` (phone) via a config `testIgnore` (an existing-test edit, so owner ruling), or WebKit on label (spec T2) | revert the extra project coverage |
| 4 | RNW does not forward `inert`/`aria-selected` as assumed (DC-2/DC-5) — **closed 24 Dec: verified in RNW 0.21.4 (R18–R30 facts F-a, F-d)** | focus leaks into hidden lists | an RNW upgrade re-checks F-a..F-e; the R-INERT and a11y "hidden lists not focusable" cases catch a regression | n/a |
| 9 | (R27; **vetoed by the owner 24 Dec: risk not taken, the staff specs run at phone width too**) staff flows not automated at phone width | a phone-browser counter regression found late | manual release rows; a11y/polling staff cases still on Pixel; Android APK Maestro covers the same screens | drop the `test.skip` line (new-file change) |
| 5 | Build budget (R5: 144 KB headroom before 14-B) | `build-output.spec.ts` red | staff code is already in the bundle (one Expo Router app); new code is a few helpers [Likely < 5 KB] | n/a |
| 6 | Hosted dev writes by staff specs (`@dev-write`) | dev growth, reconciliation part 8 noise | pool staff, throwaway centres, teardown deactivates; part 8 read in B8 | n/a |
| 7 | Laptop browser ≠ Playwright Desktop Chrome (zoom, trackpad, sleep) | staging finding late | checklist rows 2–3 | fix forward |
| 8 | Cold E2E APK build at B5 | +~15 min once | expected | n/a |

## Proof of done (AC → test → result)
Result is filled by the verifier (run id + pass/fail), never by the author. Runs: PR CI (B5) — · hosted dispatch (B8) — · reviewer (B6) —
| AC | Level | Test file(s) | Step | Result |
|---|---|---|---|---|
| Staff parity (metric 2) | pw-web | `staff-signin`, `staff-queue`, `staff-post-serve`, `staff-takeover`, `staff-guest`, `staff-member-view`, `staff-access`, `staff-cancel` `.spec.ts` | B2, B3 | |
| Tap counts = `maestro-taps.test.sh` (metric 1) | pw-web | the staff specs (`counted`) | B2 | |
| AC-6 / W10 idle on Queue; `queue-signout-button`; in-flight action never cut (R26) | jt; pw-web | `webPlatform.web.test.ts`; `idle.spec.ts` | B4 | |
| AC-8 no CSP violations on staff screens | pw-web | guard fixture in every staff spec | B2–B4 | |
| AC-12 queue polling pause | pw-web | `polling.spec.ts` (staff case) | B2 | |
| AC-13 / W4 a11y, W6 reflow on Queue | pw-web | `a11y.spec.ts` | B2, B3 | |
| UX-AC-W2 keyboard (staff) | pw-web @desktop | `staff-queue`, `staff-signin`, `staff-guest`, `staff-cancel` | B2, B3 | |
| UX-AC-W3 sheets are dialogs (cancel, guest, takeover, More) | pw-web | `staff-cancel`, `staff-guest`, `staff-takeover`, `staff-queue` | B2, B3 | |
| W-rules / R12 / R12B | st; jt | `web-app-source.test.ts`, `webProps*.test.ts`, `WebQueueBar*.test.tsx` | B2, B3 | |
| Android unchanged | jt; st; mae | 11 jest suites (unedited), `mobile-native-unchanged`; label run | B2–B5 | |
| OD-5 laptop layout | pw-web | `staff-queue.spec.ts` "laptop" describe | B2 | |
| UX-AC-W8 TalkBack staff; laptop check | manual | R1.1 checklist rows 1–7 | release | |

## Approved existing-test edits (ruled: #1 and #2 by the architect, #3 by the orchestrator, 24 Dec; all listed in PR #152)
1. `scripts/tests/web-app-source.test.ts:154`: export-name list + `webInertProps`, `webTabProps` (exact list; stricter, nothing weakened; same kind as the R10 edit). **Ruled owner default (standing instruction 22 Dec 23:09) by the architect, 24 Dec (R19, R23).** If the owner wants to rule it personally, B2's `test:` commit waits for that ruling.
2. `scripts/tests/web-app-source.test.ts:154`: export-name list + `webCheckboxProps`. The list is now exactly `['webCheckboxProps','webHeadingProps','webHiddenProps','webInertProps','webRadioProps','webSubmitProps','webTabProps','webTextInputProps']` (exact list, stricter, nothing weakened). **Ruled 24 Dec (R46, B3; aligned edit, owner rule 23 Dec).** Added to this list 25 Dec (reviewer B6 F-4; it was already recorded in R46 and PR #152).
3. `apps/mobile/src/components/web/WebQueueBar.web.test.tsx` (B2 case "each press calls onRefresh exactly once", plus the tester's own B4 press case): `await` added to every `fireEvent.press` (RNTL 14.1.0 `fireEvent` is async; unawaited presses leaked act scopes, "overlapping act() calls", and later renders in the file never appeared). Nothing else changes; same assertions (exact press counts 1, 2). **Ruled by the orchestrator, 24 Dec, under the owner rule 23 Dec "aligned or stricter edits count as approved".**
Append-only changes to 14-A test files (`R12_FILES`, new `R12B_FILES`, appended cases in `a11y`/`polling`/`idle`/`webPlatform*`/`webProps*` tests) are not edits of existing assertions (S11/S12 precedent). No other existing test may change; the 11 suites stay untouched.

## Estimate
**10 checkboxes** = 1 batch loop (B2) + 2 single loops (B3, B4) + full suite (B5) + merge (B7) + 5 trivial/reading (B0, B1, B6, B8, B9). Sizes: B0 0.1 · B1 0.3 · B2 1.6 · B3 0.5 · B4 0.6 · B5 0.4 · B6 0.2 · B7 0.1 · B8 0.2 · B9 0.1 = **4.1 step-days** [Likely]. Intent said 5–7. It is less because of batching, and because 14-A built the shims, idle and the dialog behaviour.
**Hours (elapsed, CI included, 10/12/14-A pace)** [Uncertain]:
- B0 1 h; B1 1.5 h;
- B2 ≈ 7 h (tester 2 h + red run 0.5 h + builder 2.5 h + green run 0.5 h + verifier 1 h + one fix round 0.5 h);
- B3 ≈ 2.5 h; B4 ≈ 3 h;
- B5 ≈ 2 h (cold APK + android); B6 1 h; B7 0.5 h; B8 1.5 h; B9 0.5 h.
- **Total ≈ 20 h ≈ 2.5 working days** from the start gate.

Earliest start = 14-A merge + 11-B merge (both open on 24 Dec). B1 and test drafting can run before the gate, which brings it to ≈ 2 days after the gate.

**Revised estimate (architect, 24 Dec, after R18–R30)** [Uncertain: CI time per run not yet measured with staff specs]:
- B0 1 h; B1 0 h on the critical path (ruled here; R30 doc copies run beside B2);
- B2 ≈ 6 h (R23 no observer, R27 one staff pass fewer per run; R27 vetoed by the owner 24 Dec, so add ≈ 10–15 min per web-app run);
- B3 ≈ 2.5 h (single, R29);
- B4 ≈ 2.5 h (R26: no `queue.ts`/hold work, −1 h; + android e2e in the same green run, R28);
- B5 ≈ 0.5 h (reading of B4's labelled run, R28; was 2 h); B6 ≈ 0.5 h net (runs during B4's CI, R28); B7 0.5 h; B8 1.5 h; B9 0.5 h.
- **Total ≈ 15.5 h ≈ 2 working days from the start gate** (was ≈ 20 h). **Owner option R29** (fold B3 into W-STAFF): ≈ 14 h.
- Step-days: B0 0.1 · B1 0.1 · B2 1.4 · B3 0.5 · B4 0.4 · B5 0.1 · B6 0.1 · B7 0.1 · B8 0.2 · B9 0.1 = **3.1** (was 4.1).
- Tripwire cut (1) below is already applied to the flow specs by R27 (WebKit kept, Pixel dropped for `staff-*.spec.ts` only). **Not applied: R27 vetoed by the owner 24 Dec.**

**Tripwire:** if B2 is not green within 1.5 working days of its `test:` commit, the planner proposes cuts (each needs an owner ruling):
- (1) staff specs on `web-app-desktop` + `web-app-webkit` only;
- (2) DC-5 inert deferred with a manual keyboard row;
- (3) the 200 % zoom laptop assertion manual.

Not recommended to cut: B3, B4, the tap counts, B5's Android run.

## Decisions (planner judgment calls)
- **P-B1 New branch `feat/14-web-app-b`** after 14-A merges, rather than reusing 14-A's branch: a clean diff for the reviewer and the verifier, and the feature folder is unchanged.
- **P-B2 One screen batch (W-STAFF)** covering every staff screen and every parity spec (owner 24 Dec 07:13). Accepted D-44 risk: one red run covers many tests, so a wrong-reason failure can hide; the tester records one line per failing test, and the verifier checks each.
- **P-B3 B3 single although its source diff is only spreads + Refresh**, because its tests drive the refund writer (CLAUDE.md "ledger/credit writes", I-5 precedent). Folding it into W-STAFF would save ≈ 1.5 h; that needs an owner ruling, which is not assumed.
- **P-B4 Laptop coverage = the existing `web-app-desktop` project (Desktop Chrome) + `@desktop` tags on every staff spec + a 1366 × 768 `test.use` describe**, with no Playwright config edit (which would be an existing-test edit after 14-A merges).
- **P-B5 Refresh and Sign out in a native-null second header row (DC-3)**, so the shared header style is untouched (W-1). The Sign out half is added in single step B4 (session).
- **P-B6 `holdIdle` at `invokeQueueAction`**, the only queue-action call site [Certain at e002c19]. Member "Done with tea" also takes the hold, harmlessly: members are never idle-scoped. **Superseded by R26 (architect 24 Dec): no hold; `click` counts as input.**
- **P-B7 Tap-count parity measured, not re-pinned:** the web specs assert B0's recorded `maestro-taps.test.sh` totals; `maestro-taps.test.sh` itself is untouched.

## Session log
### 2026-12-24 — planner: 14-B plan draft (plan-14B.md)
- **Read:** CLAUDE.md, architecture.md (D-70, D-71), spec.md (14-B split, §3.12, §6.3, §6.8, T6/T9 maps, OD-5), ux.md (§0, §2, §4, §6, §7), plan.md (S0–S22, rulings R1–R17, W-1..W-6, Deviations, AC map 14-B), 11's staff screens at wp-11 e002c19 (`components/queue/*`, `StaffHome`, `StaffCenterChooser`, `HomeScreen`, `ConnectionStatusLine`, `app/queue/*`, `lib/queue.ts`, `lib/useQueueAction.ts`, `lib/useStaffQueue.ts`), `web-app/playwright.config.ts`, `web-app-source.test.ts` R12 rule.
- **Produced:** this file (draft). It was written to a separate file because another agent is editing plan.md.
- **State:** draft, not reviewed. 8 open design calls (DC-1..DC-8) with recommendations; B1 resolves them before any code. 1 batch + 2 singles + merge path.
- **Assumptions:**
  - [Certain] `invokeQueueAction` is the only `queue-action` client path.
  - [Certain] the hidden counter lists use `opacity: 0` and stay in the DOM.
  - [Certain] `web-app-desktop` runs only `@desktop|@smoke`.
  - [Likely] staff flows already run on web after 14-A, so many parity cases are green on arrival.
  - [Uncertain] RNW forwarding of `inert`/`aria-selected`.
  - [Uncertain] 11-B line numbers at merge.
  - [Uncertain] the calendar.
- **Next:**
  - Architect reviews this draft.
  - Orchestrator merges it into plan.md's "14-B (placeholder)" section when plan.md is free (or links it from there).
  - B1 can start once 11 B9 passes.

### 2026-12-24 — architect: 14-B plan review + rulings R18–R30 (B1 design calls)
- **Read:** CLAUDE.md, architecture.md (D-44, D-57, D-71, Test paths), plan.md (W-1..W-6, R1–R17, Approved existing-test edits), spec.md (§3.12, §3.13, §6.3, §6.8, 14-A/14-B split), ux.md (§0.9, §2, §4), this draft; react-native-web 0.21.4 `dist` (`createDOMProps`, `forwardedProps`, `Pressable`, `PressResponder`, `View`), react-dom 19.3 client; 14 head `webPlatform.web.ts`, `webProps.web.ts`, `web-app-source.test.ts` (l.154, R12 rule), `webPlatform.web.test.ts`, `app/index.tsx`; wp-11 e002c19 `CounterTabBar`, `QueueFilter`, `StaffCenterChooser`, `StaffHome`, `QueueScreen` (lists, header), all hidden-glyph sites in the 14-B files, `lib/queue.ts`, every `actions.send`/`retry` caller, `QUEUE_ACTION_TIMEOUT_MS`.
- **Produced:** "Architect rulings R18–R30" in this file; affected rows of Files that change, B1/B2/B4/B5, Fast-lane, Risks, Proof table, Approved edits and Estimate amended and marked. Not committed (per orchestrator). spec.md, ux.md, architecture.md not edited (R30 lists the text to change).
- **State:** DC-1..DC-8 ruled; B1 no longer gates B2. Plan findings fixed: CounterTabBar has no tab array (R19 exact edits); the chooser's `onPress` commits, so select-on-arrow would open the wrong centre's Queue (R20 focus-only); QueueScreen's conditional `accessibilityElementsHidden` would make the R12 rule hide the visible list (R24 file split + R-INERT); Space does not press a tab or radio in RNW (R19 handles Space). Option (a) chosen for titles (R25), no hold (R26). No architecture-lock action needed before B2; no D-71 decision text changes.
- **Assumptions:**
  - [Certain] RNW 0.21.4 forwards `inert` and explicit `aria-selected`, ignores `accessibilityState`, presses on Enter for any Pressable and on Space only for buttons.
  - [Certain] every queue action at e002c19 starts from a user activation and settles within 10 s.
  - [Likely] screen-reader activations fire `click` without `pointerdown` in some browser/AT pairs (hence R26's `click`).
  - [Uncertain] CI minutes saved by R27; 11-B line numbers at merge (B0 re-reads).
- **Next:**
  - Orchestrator: confirm with the owner R27 (coverage trim) and R29 (B3 fold, only if the owner wants the 1.5 h); otherwise the owner defaults stand.
  - Verifier: check R18–R30 against this log (B1 trivial check).
  - Tester: B2 tests from R19–R25 and R27 as soon as B0 passes.
  - Orchestrator, when the files are free: R30 copies (spec §3.14 etc. by architect; ux §4 by designer; architecture.md release-checklist wording at 14-B close-out under 14's lock).

#### owner decisions · 2026-12-24 (AskUserQuestion)
- **R27 vetoed:** keep all three web-app projects (Pixel Chromium, iPad WebKit, Desktop Chrome) for the new staff specs — no `test.skip` for Pixel. Estimate +10–15 min per web-app CI run.
- **R29:** B3 (cancel/refund) stays a separate single step (recommended).
- Also from 24 Dec 07:13 IST: batch low-risk screen steps (W-STAFF as one batch).

#### orchestrator · B0 start gate · 2026-12-24 13:56 IST
- Owner asked to start 14-B in parallel (13:54). Gate state: 14-A merged (#147, 1f971a2); 11-B merged (#149, 84c6f21), its dispatch proof 51517450371 read (only single-shot T14 breached: known intermittent, owner ruling 23 Dec). 14-A S21 partial: hosted CORS PASS in dispatch 51534564600 (the R1 stop condition did not fire); the web-app deploy failed ("Project not found", fixed-forward by PR #151 + owner re-entered `VERCEL_WEB_APP_PROJECT_ID` 13:42), so the hosted web-app checks are pending. Deviation from the start gate recorded: 14-B's PR CI uses ephemeral stacks and does not depend on the hosted web-app deploy; B7 merge still requires 14-A S21 complete.
- Branch `feat/14-web-app-b` from origin/main 1f971a2 (BASE_14B). Final-review cut-off (owner 24 Dec 09:33) applies to B6.

### 2026-12-24 — tester: B0 (tester part) + B2 W-STAFF tests first, red confirmed
- **Read:** CLAUDE.md, architecture.md (D-44, D-70, D-71, Test paths), plan-14B.md (R18–R30, owner decisions 24 Dec: R27 vetoed, R29 B3 single), plan.md (L-1..L-11), spec.md §3.12, ux.md §0, §2, §4, §6, §7; 11-B staff sources at BASE_14B 1f971a2; `maestro-taps.test.sh`; docs/test-data.md; RNW 0.21.4 `Modal`.
- **B0 (tester part).** main = BASE_14B = 1f971a2 (14-A #147 + 11-B #149). No "Files that change" target moved or vanished; only line shifts (QueueScreen +51, HomeScreen +2, CancelSheet +6). **Line numbers for the builder (head 1f971a2):**
  | Row | Plan (e002c19) | Head |
  |---|---|---|
  | QueueScreen R12B glyph | 240 | 240 |
  | QueueScreen list containers (`webInertProps(!visible)`) | 1117, 1151 | opening `<View` 1168 and 1202 (attributes 1172–1173, 1206–1207) |
  | QueueScreen header `</View>` (WebQueueBar right after, before `<View style={s.status}>`) | 1217 | 1268 |
  | QueueScreen R12B glyphs | 1224, 1236, 1348, 1374 | 1275, 1287, 1400, 1426 |
  | StaffCenterChooser R12 "i" / R12B radio dot | 75 / 96 | 75 / 96 |
  | QueueOrderCard R12 (ActivityIndicator) / R12B | 333 / 290, 358, 371, 719 | element opens 330 (attribute 333) / 290, 358, 371, 719 |
  | TakeOverSheet R12 · GuestVisitSheet R12 · GuestTag R12B | 184 · 489 · 11 | 184 · 489 · 11 |
  | ConnectionStatusLine R12 | 37, 55 | 37, 55 |
  | HomeScreen R12 "i" | 137 | 139 (14-A `WebRefreshButton` line 133 kept) |
  | index.tsx R11 line · `<HomeScreen` · HomeScreen `<StaffHome` · StaffHome first early return | l.80 | 80 · 266 · 101 · 71 |
  | CounterTabBar, QueueFilter, StaffHome, not-served.tsx, lib/queue.ts | — | unchanged since e002c19 |
  | B3: CancelSheet R12 | 289, 306 | 295, 312 |
  | B3: NotServedScreen header row / R12B | 180–187 / 210, 297, 332, 352 | `<View style={s.header}>` 179, Back 180–187, `</View>` 188 / 210, 297, 332, 352 |
  | B4: webPlatform.web.ts `installIdle` event list | — | 326 |
- **Tap totals (maestro-taps.test.sh, green at 1f971a2):** staff-queue **9 = 7 state changes + 2 tab switches** (delta: plan B0 expected "8 = 7 + 1"; 11 B7 E-17 added the Post-serve tab switch); member-done-tea 7 = 6 + 1; staff-guest 6; staff-takeover 2; staff-cancel-refund 5. The web specs assert these (`MAESTRO_TAPS` in test-utils/staff.ts).
- **Pool-staff helpers (docs/test-data.md + e2e test-utils):** `freshPoolStaff(center)` / `postQueueAction` / `cancelWithRefund` (apps/web/e2e/test-utils/queue-action.ts); `createPoolMember({ role, centerId })`, `assignRole`, `revokeRole`, `activeAssignments`, `createGuestVisit`, `endGuestVisit` (admin-db.ts); Maestro side `queue.js staff_create` / `start_as` / `step_as` / `takeover_as` / `drain` ("E2E Tmp Maestro Staff <n>", ephemeral only). New: apps/web/e2e/web-app/test-utils/staff.ts.
- **L-1 sweep (baseline, before the commit):** `apps/web/lib/**`, `apps/web/e2e/**`, `apps/mobile/src/**/*.test.*`, `scripts/tests/**`, `supabase/tests/**`: nothing pins the B2 targets except `web-app-source.test.ts` l.154 (approved edit #1) and the R12 list (append-only). `web-app-wiring.test.sh` counts regression steps, not spec files. Baseline local: `web-app-source.test.ts` 21/21, `webProps*` 35/35 green.
- **Produced (`test:` aeb6363, fix-ups 8ff0b85, 24caec1):**
  - jt: `lib/webProps.test.ts` + `webProps.web.test.ts` appended (R19 `webTabProps` shape, roving tabIndex, `aria-selected`, Left/Right wrap + rAF focus by `data-wp-tab`, Space selects without focus move, Enter/Up/Down untouched, `webRadioProps` unchanged; R23 `webInertProps` frozen `{ inert: true }` / `{}`); new `components/web/WebQueueBar.test.tsx` (native null) and `WebQueueBar.web.test.tsx` (one Refresh "Refresh queue", press → `onRefresh` once, no Sign out without `onSignOut`).
  - st: `web-app-source.test.ts` l.154 aligned edit (+ `webInertProps`, `webTabProps`; the only existing-assertion change); `R12_FILES` + the 6 R24 files; new R12B (string literal "no", exactly one spread, guard: no focusable inside, import), R-INERT (same expression, ≥ 2 sites, import), no inline `aria-selected=`/`inert=` (own constant), WebQueueBar export pair, CounterTabBar spreads `webTabProps` on one Pressable.
  - pw-web: new `staff-signin`, `staff-queue` (incl. "laptop" describe at 1366 × 768 and the More-sheet dialog case), `staff-post-serve`, `staff-takeover`, `staff-guest`, `staff-member-view`, `staff-access` `.spec.ts`; `a11y.spec.ts` + `polling.spec.ts` staff describes appended (0 lines removed). Every describe tagged `@desktop`; **no `web-app-chromium` skip** (owner veto of R27); only Tab-walk cases skip WebKit (WebKit skips buttons on Tab, 14-A pattern). Writes: pool staff/members at `e2e-tmp-*` only, every visit ended in `finally` (cancel, `refund:false`), writing cases tagged `@dev-write`.
- **Red (L-9 local, then CI).** Local: `pnpm --filter @wp/mobile test` 34 failed / 1051 passed (4 suites: webProps, webProps.web, WebQueueBar, WebQueueBar.web: `webTabProps`/`webInertProps` undefined, module `./WebQueueBar(.web)` not found); `node --test scripts/tests/web-app-source.test.ts` 9 failed / 20 passed. `pnpm lint`, `pnpm typecheck` 0 errors.
  - **CI run 51557283017** (head 24caec1, the red of record): `unit` job 159343658738 failed (same 34 jest failures; scripts bail, proven locally above); `web-app e2e` job 159343658872 failed: **44 failed / 257 passed / 18 skipped**, every failure for its expected reason (15 tests × 3 projects; the laptop Tab-walk is WebKit-skipped):
    - `web-app-source` l.154 export list — missing `webInertProps`, `webTabProps` · R12 — 6 new files lack `webHiddenProps` spreads/import · R12B — QueueScreen 240/1275/1287/1400/1426, chooser 75/96, card 290/358/371/719, GuestTag 11 unspread · R-INERT — QueueScreen 1168/1202 no `webInertProps(!visible)` · WebQueueBar files missing · CounterTabBar no `webTabProps`.
    - jest `webProps(.web)` R19/R23 — helpers undefined · `WebQueueBar(.web)` — module not found.
    - `staff-queue` keyboard parity — ArrowLeft on Tea does not select Post-serve (no `aria-selected`) · R21 Refresh — no `web-refresh-button` on the Queue · R25 title — "Wellness Pass" · R19 tabs — `aria-selected` null on all tabs · R20 filter — no `aria-checked` · R23 — 0 `inert` elements · laptop budget — no Refresh row · laptop keyboard — Refresh not reachable (and unselected tabs are Tab stops).
    - `staff-signin` chooser parity — Queue title "Wellness Pass" after the choice · R20 chooser keyboard — rows lack `aria-checked`, both rows `tabindex=0`.
    - `staff-member-view` — title after "Staff view" is "Wellness Pass".
    - `a11y` staff — chooser, Queue (tea), More sheet, take-over sheet: axe `aria-required-attr` (critical) on the role=radio rows / My queue / All without `aria-checked`.
  - **Green on arrival (recorded, not reds):** click parity staff-queue (9 = 7 + 2) and member-done-tea (7 = 6 + 1), staff-fifo, staff-counter-switch, Post-serve Tea done, takeover (2 clicks) + its dialog, guest (6 clicks) + ice + its dialog/radios, member view check-in, access-changed, signin-staff, multi-center, More dialog, laptop reflow (1366 and 683 px), staff polling pause.
  - Earlier red runs 51549154995 and 51553814482 are superseded: they also held wrong-reason failures in my tests (ice codes `with_ice` → menu_items_code_check; polling `visibleAt` taken after the event; R23 setup used a locked shake that My queue never shows; a desktop guest-dialog Tab walk during the menu load). Fixed in 8ff0b85 / 24caec1; none of them was re-run into green (L-3).
- **testIDs for the builder (B2): none new.** The Queue Refresh reuses `WebRefreshButton`'s own `web-refresh-button` (ux §7); chooser rows are found by role radio + name. (`queue-signout-button` is B4.)
- **Job time (risk 3):** `web-app e2e` 18m16s / 18m03s / 19m04s on the three red runs vs 10m30s on 14-A's green 51513536844 (≈ +8.5 min; the green run will be somewhat longer, as failing cases stop early).
- **Findings needing a ruling (not blocking B2; my tests carry two named, logged axe exceptions so B2 can go green):**
  - F-1 (designer/architect): the Queue renders the centre name and each list heading as headers, so more than one visible h1 (UX-AC-W4 "one h1"). Not asserted on the Queue; a fix (e.g. `webHeadingProps(2)` on the list headings) is outside B2's rows.
  - F-2 (designer): axe `label-content-name-mismatch` (serious, WCAG 2.5.3) on the Tea and Shake tabs (visible "Tea · 1" vs name "Tea counter, 1 token"; Post-serve passes). Exception in `a11y.spec.ts` staff `axeStaff`, matched by `data-testid="queue-tab-(tea|shake)"`, logged as `[14-B B2 recorded exception]`.
  - F-3 (architect): axe `aria-allowed-attr` (critical) on a role-less `<div aria-modal="true">` while a sheet is open (RNW 0.21.4 `ModalContent` sets `role` only on the active modal, l.42–44). Exception limited to a role-less element whose only offending attribute is `aria-modal`, logged the same way.
  - F-4: plan B0's expected staff-queue total (8) is stale; 9 is asserted (see Tap totals).
- **State:** B0 tester part done; B2 tests committed and red for the expected reasons; builder may start B2 (no testIDs to add). No box ticked (verifier ticks).
- **Assumptions:** [Certain] every red listed above is for the stated reason (read from job logs). [Likely] the laptop height budget (≤ 384 px) is reachable with a single Refresh row at 1366 × 768 (not measurable before the bar exists; if not, designer/architect call per R21). [Likely] the 700 ms "one read on return" window in the staff polling case holds at the default 2 s interval. [Uncertain] F-3's offending node is the inactive modal rather than the active one (no DOM dump; the dialog contract cases pass).
- **Next:** builder B2 (rows as listed; numbers above); verifier reads red 51557283017 (jobs 159343658738, 159343658872) after the green run; orchestrator routes F-1..F-3 (rulings) and F-4 (plan text).

### 2026-12-24 — builder: B2 W-STAFF build pass — Blocked - needs tester (3 test findings; 1 also needs architect)
- **Read:** CLAUDE.md, architecture.md (D-44, D-71, Test paths), this file (R18–R30, Files that change, tester B0 line table, owner decisions 24 Dec), the tester's red run 51557283017 (jobs 159343658738, 159343658872), the B2 tests (aeb6363, 8ff0b85, 24caec1), RNW 0.21.4 `AccessibilityInfo`, `webPlatform.web.ts` focus shim.
- **Produced:** `build:` a83cf82 (B2 rows only, tester's head line numbers): `lib/webProps.ts`/`.web.ts` + `webTabProps` (R19) and `webInertProps` (R23, frozen `INERT`/`EMPTY`); new `components/web/WebQueueBar.tsx` (native null) / `.web.tsx` (row with `WebRefreshButton` "Refresh queue"); `QueueScreen` (`WebQueueBar` after the header `</View>`, `webInertProps(!visible)` on both list containers, R12B glyph spreads); `CounterTabBar` (R19 exact), `QueueFilter` and `StaffCenterChooser` (R20 exact); R12/R12B spreads + one `webProps` import line in QueueOrderCard, TakeOverSheet, GuestVisitSheet, GuestTag, ConnectionStatusLine, HomeScreen, StaffCenterChooser; titles R25 option (a) in `app/index.tsx`, `HomeScreen`, `StaffHome`. No testIDs added (none listed). No test path touched.
- **Local:** `pnpm lint` 0, `pnpm typecheck` 0, `pnpm --filter @wp/mobile test` 69 suites / 1085 tests pass (11 suites unedited and green), `scripts/tests/run.sh fast` 293/293 (web-app-source 29/29), `pnpm build` exit 0.
- **CI run 51565256382 (head a83cf82), attempt 1: FAILED, not re-run (L-3).** Every job green except `web-app e2e` (job 159370280878, 15m49s; 292 passed / 8 failed / 19 skipped; initial JS gz 790,206 B ≤ 921,600). The 8 failures are 3 tests, none caused by a missing B2 row:
  1. `staff-queue.spec.ts:281` R19 tab bar (all 3 projects) — l.298 expects `queue-action-shake-001`/`queue-card-shake-001` on the Shake tab, but `queueWithOneVisit` gives a freshly checked-in visit whose shake is `locked`, and the Shake list shows only `ON_COUNTER` states (`QueueScreen` `inShake`, 11-B, unchanged by 14-B). The tab keyboard itself passed (aria-selected, focus follows, tabindex `-1,0,-1` asserted before l.298). **Test setup wrong → tester** (same class as the R23 locked-shake fix in 8ff0b85).
  2. `staff-signin.spec.ts:82` R20 chooser keyboard (all 3 projects) — the first ArrowDown moved focus to row 2 (passed); the second ArrowDown did not reach row 1 ("ArrowDown wraps to the first centre": row 1 `inactive`). [Likely] cause: a timing race in the test. `StaffCenterChooser` focuses its h1 150 ms after mount (`FOCUS_DELAY_MS`, via the 14-A `sendAccessibilityEvent` focus shim). The test focuses row 1 and presses ArrowDown right after the chooser appears, so the h1 takes focus during the 800 ms wait, and the next ArrowDown lands on the h1. The arrows are symmetric, so a code fault cannot fail only the second press. → tester: wait for the h1 focus to settle (≥ 150 ms after the chooser shows) before `row.focus()`. [Uncertain: the artifact cannot be downloaded from this workspace (blob host blocked), so I have not seen the focused element.]
  3. `a11y.spec.ts:329` sheets (chromium, desktop) — the More sheet passes. The guest sheet fails axe `aria-dialog-name` (serious) on `div[role="dialog"][aria-modal="true"]` (`BottomSheet`'s RNW `Modal`, no accessible name). This failure was hidden in the red run, which stopped at the More-sheet `aria-required-attr`. A fix (a name on the dialog) is in `BottomSheet.tsx`, which is not in Files that change, or else a third named exception. → **tester + architect** (new finding F-5, same family as F-3).
- **Fix attempts used: 0 of 3.** None of the three is a code defect in a B2 row, so I made no code change after the red.
- **Deviations from plan:**
  - D-B2-1: `CounterTabBar` `onSelect: (j) => onSelect(TABS[j]!)` and `QueueFilter` `SEGMENTS[j]!.value`: R19/R20 text has no `!`; `noUncheckedIndexedAccess` (tsconfig.base) needs it for typecheck. No behaviour change.
- **State:** B2 builder pass done for every row; green blocked on the three test findings. Box not ticked.
- **Assumptions:** [Certain] findings 1 and 3 (read from the job log and the source). [Likely] the finding-2 cause. [Certain] native output is unchanged: native helpers return the shared frozen `{}`, `WebQueueBar` is native-null, index passes `onWebTitle={undefined}` on native, and all 11 jest suites are unedited and green.
- **Next:** tester fixes 1 and 2 (`test:` commit) and takes 3 to the architect (BottomSheet dialog name in 14-B scope vs a recorded exception). Then the builder gets one more push for any ruling that adds a source row, and the green run after that.

#### orchestrator · architect rulings R42–R45 · 2026-12-24 (recorded; owner default, standing instruction 22 Dec 23:09)
- **R42 (F-1, more than one h1 on the staff Queue):** accepted for R1.1 as a named exception to UX-AC-W4 "one h1" (Queue only; amends spec §3.12 R10's staff note); follow-up after R1.1: `webHeadingProps(2)` on QueueScreen list/section/loading headings + tester "exactly one h1" case and `[role="heading"]` selector at staff-queue.spec.ts l.414.
- **R43 (F-2, label-in-name on Tea/Shake tabs):** named axe exception `label-content-name-mismatch`, nodes `queue-tab-(tea|shake)` only, logged `[14-B B2 recorded exception]`; follow-up: one shared label starting with the visible text (designer copy + tester edits of CounterTabBar/QueueScreen tests and queue.js).
- **R44 (F-3, role-less `aria-modal` from RNW ModalContent on a sheet still animating in):** named exception limited to `aria-allowed-attr` / `aria-modal` on a node with no role; Risk 4 gains **F-f**: re-check RNW ModalContent role/aria-modal ordering on any RNW upgrade.
- **R45 (F-5, dialog with no accessible name):** fix in B2. **New Files-that-change row:** `mobile/components/BottomSheet.tsx` | mod | exactly `accessibilityLabel={title}` on the `<Modal>` (l.77); nothing else (web: becomes `aria-label` on `div[role=dialog]`; native: not passed to the host view). Tester adds: pw `a11y.spec.ts` cases waiting for `getByRole('dialog', { name: 'More' | 'Add a guest', exact: true })` then `axeStaff` → `[]`; jt `BottomSheet.test.tsx` appended case `Modal.props.accessibilityLabel === title`. No existing assertion changes.
- B2 builder run 51565256382 (a83cf82): 8 e2e failures = 2 test defects (staff-queue.spec.ts:281 locked shake on the Shake tab; staff-signin.spec.ts:82 chooser focus race vs the 150 ms heading focus) + F-5. Not re-run (L-3).

### 2026-12-24 — tester: B2 same-step test fixes + R45 tests (red)
- **Read:** builder handoff 7b0aa2b, rulings R42–R45 (2fdb847), builder red 51565256382 (web-app e2e job 159370280878).
- **Produced (`test:` e82960e):**
  - `staff-queue.spec.ts` R19 tab bar: setup now takes the tea through (staff start/step/step, then the member's `tea_done`, real queue-action) so a queued shake is on the Shake tab. The keyboard assertions are unchanged.
  - `staff-signin.spec.ts` R20 chooser: waits until the heading "Choose your center" has focus (the 150 ms focus) before it focuses a row. The arrow assertions are unchanged.
  - R45: `a11y.spec.ts` gets two cases appended: the dialog is found by `getByRole('dialog', { name: 'More' | 'Add a guest', exact: true })`, then `axeStaff` → `[]`. `BottomSheet.test.tsx` gets one appended case: the host `Modal` has `accessibilityLabel` equal to the title, and it follows a title change. No existing assertion changed: 0 lines removed in either file.
- **Red, CI run 51570351386 (head e82960e):**
  - `unit` job 159387716864: 1 failed / 1085 passed, `BottomSheet — dialog name (14-B R45)`, because `accessibilityLabel` is undefined. Proven locally too. Scripts tests are 29/29 locally.
  - `web-app e2e` job 159387717063: 9 failed / 297 passed / 19 skipped, 16m47s. In each of the 3 projects:
    - `a11y.spec.ts:380` R45 "More": no dialog named "More".
    - `a11y.spec.ts:380` R45 "Add a guest": no dialog named "Add a guest".
    - `a11y.spec.ts:329` sheets: axe `aria-dialog-name` on the guest `div[role="dialog"]` (F-5).
  - Every reason is R45; the builder's one-line `BottomSheet` change clears them.
  - The two fixed tests (`staff-queue.spec.ts:281`, `staff-signin.spec.ts:82`) pass in all three projects, with the same keyboard behaviour exercised.
- **Process note:** I pushed e82960e while CI run 51569450051 was still in flight on 7b0aa2b. That was a full ci run of the builder head; the builder's docs push had triggered it. This broke the "push only when no run is in flight" rule; it caused no interference beyond a parallel run. That run is not this step's evidence.
- **testIDs:** none new.
- **Next:** builder adds the R45 row (`accessibilityLabel={title}` on the `<Modal>` in BottomSheet.tsx l.77), then the green run, then the verifier.

### 2026-12-24 — builder: B2 R45 + green run
- **Read:** rulings R42–R45 (2fdb847), tester handoff a6216d8 (red ci 51570351386: unit 159387716864, web-app e2e 159387717063), `BottomSheet.tsx`.
- **Produced:** `build:` 365b942. `components/BottomSheet.tsx` l.77: `accessibilityLabel={title}` added to the `<Modal …>`, nothing else (R45 row). This was attempt 1 of this round. The earlier B2 code (a83cf82) is unchanged.
- **Local:** lint 0, typecheck 0, `pnpm --filter @wp/mobile test` 69 suites / 1086 tests pass, including the new BottomSheet R45 case. `web-app-source.test.ts` 29/29.
- **Green run: ci 51576354619, head 365b942, attempt 1, every job success.**
  - `web-app e2e` job 159407353082: 306 passed, 0 failed, 19 skipped. Job time 16m54s, against 10m30s on 14-A's green run (risk 3).
  - Initial JS gz 790,211 B, within the 921,600 B budget.
  - Waited for a6216d8's run 51573465796 to finish before pushing (L-8). Nothing was re-run (L-3).
- **Deviations from plan:** D-B2-1 only (`!` after `TABS[j]` and `SEGMENTS[j]` for `noUncheckedIndexedAccess`, logged in the entry above). R45 is exactly as ruled.
- **State:** B2 green. Box not ticked (verifier).
- **Assumptions:**
  - [Certain] On native, the Modal's `accessibilityLabel` does not reach the host view (R45). The 11 jest suites are unedited and green.
- **Next:** the verifier reads red 51557283017 (jobs 159343658738, 159343658872) and 51570351386, and green 51576354619. It checks the diff a83cf82 + 365b942 against the B2 rows, R45 and D-B2-1, then ticks B2.

#### verifier · B2 (batch W-STAFF) · 2026-12-24
- Read: aeb6363, 8ff0b85, 24caec1, a83cf82, e82960e, 365b942, c3984ab; reds 51557283017 (`unit` 159343658738, `web-app e2e` 159343658872) and 51570351386 (`unit` 159387716864, `web-app e2e` 159387717063); green ci 51576354619 on 365b942.
- State: PASS (orchestrator records). Reds for the stated reasons; same-step test fixes are corrections (note: 8ff0b85 dropped the explicit `shakeInert` flag in the R23 case, still asserting 2 inert lists — not loosened in substance); only the approved l.154 edit; R43/R44 exceptions exactly scoped and logged; builder files ⊆ B2 rows + R45; W-1..W-6 clean; native unchanged; green attempt 1 (web-app e2e 306/0/19, 16m54s — risk 3); bundle 790,211 B gz. L-8 slip (run 51569450051) not evidence.
- Next: B3 (tests 3c753b9, red run 51582118160).


### 2026-12-24 — tester: B3 tests first (single; cancel, refund, Not served), red confirmed — 2 findings need a ruling
- **Read:** CLAUDE.md, architecture.md (D-44, D-48, D-55, D-65, D-71, Test paths), this file (B3 box, R12/R24, Files that change B3 rows, B0 line table), CancelSheet.tsx, NotServedScreen.tsx, app/queue/not-served.tsx, ReasonPicker.tsx, BottomSheet.tsx, useWebDialog.web.ts, QueueScreen.tsx (menu → cancel sheet), Maestro `staff-cancel-refund.yaml` / `staff-guest-cancel.yaml`, `packages/domain/src/queue.ts` (request keys), the refund audit/notes triggers (migrations 20261210000001, 20261215000002), RNW 0.21.4 `createDOMProps`, `PressResponder`.
- **Produced (`test:` 3c753b9, red-run fix a707fea; 0 existing lines removed in any file):**
  - st `scripts/tests/web-app-source.test.ts`: `R12_FILES` + `components/queue/CancelSheet.tsx`; `R12B_FILES` + `components/queue/NotServedScreen.tsx` (append-only).
  - pw-web new `staff-cancel.spec.ts` (`@desktop`, all three projects): parity staff-cancel-refund (5 clicks, toast, card leaves, visit cancelled/staff_cancelled, exactly one +1 refund beside the −1 debit, notes row reason/actor/role, one `visit.cancelled` with `after.refund_entry_id`, raw body byte-equal to `{action, visitId, reason, refund, idempotencyKey}`); UX-AC-W3 cancel sheet dialog (WebKit skipped, Tab pattern); reason picker by keyboard (Enter on chip and primary; body reason, `refund:false`, no refund row); recovery (route.fetch + abort → "We couldn't confirm this change. Try again to check." → Try again same key + body → one refund, one audit row); guest cancel (guest line + consequence, no checkbox/"Refund", `refund:false`, toast, no ledger row); Not served (title, "Refresh list" re-reads once and shows a visit cancelled after the first read, no polling, refund from the list → ✓ Refunded + toast + never offered again, refund body keys, one refund + notes + `credit.refunded`); Not served already-refunded (refund through queue-action behind the page → "This visit's credit was already refunded.", row ✓ Refunded, still one refund).
  - pw-web `a11y.spec.ts` (two cases inserted at the end of the 14-B staff describe): Not served (axe, 48 px, one h1, title, "✓" hidden, reflow 320); cancel + refund sheets (dialog named by title, axe, 48 px, "☐" hidden, glyphs).
  - `test-utils/staff.ts` (14-B file, appended): copy constants, `moreFor`, `notServedRow`/`notServedRefunded`, `isUnservedRead`, `openCancelSheet`, `openNotServed`, `visitLedger` (read-only ledger + notes + audit for one visit), `glyphHidden`, `waitFocusOn`.
  - Data: pool staff (no membership) + pool members at fresh `e2e-tmp-*` centres; refunds only through the real `queue-action` (UI, or `staffAction` setup); ledger read-only; every visit ended in `finally` (cancel, no refund). No fixture wallet.
- **Local (L-9):** `scripts/tests/run.sh fast` 289 pass / 4 fail (exactly the 4 below); web `tsc --noEmit` 0; eslint 0. Mobile jest untouched (1086 pass in CI).
- **Red of record: ci 51585439708 (head a707fea).**
  - `unit` job 159437776245: 4 failed (scripts), mobile 1086/1086 pass:
    - R12 spreads — `CancelSheet.tsx:295`, `:312` lack `{...webHiddenProps()}` · R12 import — CancelSheet has no `webHiddenProps` import · R12B spreads — `NotServedScreen.tsx:210, 297, 332, 352` (0 spreads) · R12B import — NotServedScreen has no import.
  - `web-app e2e` job 159437776421: 14 failed / 20 skipped (5 tests × 3 projects, UX-AC-W3 WebKit-skipped):
    - `staff-cancel` Not served (l.288) — title "Queue · Wellness Pass", want "Not served · Wellness Pass" (B3 row `not-served.tsx`; the Refresh/glyph asserts below it are not reached yet).
    - `a11y` Not served (l.404) — same title failure (axe, targets and one h1 already pass before it).
    - `a11y` cancel/refund sheets (l.431) — cancel sheet "☐" exposed (B3 row CancelSheet R12) **plus F-6** below.
    - `staff-cancel` UX-AC-W3 dialog (l.155; chromium, desktop) and reason picker by keyboard (l.185; all three) — **F-7** below: focus never reaches the cancel sheet title (activeElement = body).
  - **Green on arrival (recorded, not reds), all three projects:** parity staff-cancel-refund (5 clicks, byte-equal body, ledger/notes/audit), recovery (same key, one refund), guest cancel, Not served already-refunded.
  - Superseded: red 51582118160 (head 3c753b9) also had a wrong-reason failure in my keyboard cases (focus set inside a just-opened sheet before its title focus; same class as the B2 chooser race); fixed in a707fea by waiting for the title focus. Not re-run into green (L-3).
- **Findings needing a ruling (red that the B3 rows as written cannot clear):**
  - **F-6 (architect/designer; critical a11y):** in the cancel and refund sheets axe reports `aria-required-attr` (critical) on the 4 ReasonPicker radios (`role="radio"`, no `aria-checked`) and on the CancelSheet refund row (`role="checkbox"`, no `aria-checked`): both use `accessibilityState.checked`, which RNW 0.21.4 drops (F-a). Screen-reader users cannot tell which reason or whether refund is selected. Options: (a, recommended) add rows: `ReasonPicker.tsx` spreads `webRadioProps` (as ChoiceTile/QueueFilter, R15/R20) and CancelSheet's checkbox gets `aria-checked` on web via a new helper (e.g. `webCheckboxProps(checked)` in `lib/webProps`, which would need another aligned edit of the l.154 export list, owner default) (ReasonPicker is a mobile-only component); (b) a named axe exception (not recommended: real AT defect). No exception added in my tests.
  - **F-7 (architect; UX-AC-W3):** the cancel sheet opened from the card's one-row "Token 012" sheet (by click or Enter) never gets title focus on web: after the menu sheet closes, `document.activeElement` is body in all three projects, so Tab starts from the page, not the dialog. The menu sheet's own title focus works (asserted first). Likely cause [Uncertain]: the closing menu sheet (`useWebDialog` cleanup restores focus to "⋯", the RNW Modal exit / `BottomSheet` 150 ms timers) runs after the cancel sheet's title focus, and the menu's DOM is removed with focus inside. The fix is in `QueueScreen.tsx` (`openCancel` sequencing) and/or `BottomSheet`/`useWebDialog`, outside the B3 rows. The 11 jest suites cover native only; plan B3 had this case as "green on arrival".
- **testIDs for the builder: none new.** Reused: `queue-more-*`, `queue-card-*`, `queue-action-*`, `not-served-row-*`, `not-served-refunded-*`; Not served Refresh is found by role + name "Refresh list" (WebRefreshButton's own `web-refresh-button`).
- **Process notes:** pushed only with no run in flight (checked `gh run list` right before each push). Seen on the builder head c3984ab, ci 51579304046 (same code as green 51576354619): 2 failures in my B2 specs — `staff-queue.spec.ts:396` More dialog (chromium: title not inside a dialog at 979 ms) and `:118` keyboard parity (webkit: shake "Mark ready" name timing). Probably flaky timing in my tests; for the verifier's B2 reading and a later tester fix, not touched here.
- **State:** B3 tests committed and red. The builder can do the B3 rows now (they clear the unit reds, the Not served title/Refresh/"✓" and the "☐"); `a11y` sheets (F-6) and the two keyboard cancel-sheet cases (F-7) stay red until rulings add rows. Box not ticked.
- **Assumptions:** [Certain] every red above is for the stated reason (read from job logs 159437776245, 159437776421). [Likely] the Not served Refresh and "✓" asserts are red too once the title passes (no Refresh/spread in source). [Uncertain] F-7 cause.
- **Next:** orchestrator routes F-6 and F-7 to the architect (rows or rulings) before or beside the builder; builder B3 rows (+ any ruled rows); verifier reads red 51585439708 after the green run.

#### orchestrator · architect rulings R46–R47 (B3) · 2026-12-24 (recorded; owner default, standing instruction 22 Dec 23:09)
- **R46 (F-6, no `aria-checked` on ReasonPicker radios and the CancelSheet refund checkbox; credit-affecting): fix in B3.** `ReasonPicker.tsx`: `useId` + `webRadioProps({groupId, index, selectedIndex, count, onSelect})` spread on each chip Pressable (as ChoiceTile/QueueFilter). New helper `webCheckboxProps({checked, onToggle})` in `webProps.ts` (native frozen `NONE`) / `webProps.web.ts` (`aria-checked` + Space-only `onKeyDown` with `preventDefault`; Enter already pressed by RNW). `CancelSheet.tsx`: extract `toggleRefund` (guarded by `phaseRef.current === 'idle'`) and spread `webCheckboxProps` on the checkbox Pressable; request path untouched. **New/extended Files-that-change rows:** `mobile/components/ReasonPicker.tsx` (mod, exactly R46); `mobile/lib/webProps.ts` + `webProps.web.ts` (+ `webCheckboxProps`); `CancelSheet.tsx` row (R12 + R46). **Approved existing-test edit #2 (aligned, owner rule 23 Dec):** `scripts/tests/web-app-source.test.ts` l.154 export list → exactly `['webCheckboxProps','webHeadingProps','webHiddenProps','webInertProps','webRadioProps','webSubmitProps','webTabProps','webTextInputProps']`. Tester appends: webProps native/web cases, ReasonPicker native case.
- **R47 (F-7, cancel sheet opened from the token's one-row sheet lands focus on `body` on web): fix in B3, `apps/mobile/src/lib/useWebDialog.web.ts` only** (module-level open-dialog stack; cleanup restores `before` only if still in the page and the stack is empty or `before` is inside the new top dialog; while on top, capture `focusin` outside → focus title, `focusout` to body → next-frame focus title; R35 Escape/keyup and Tab trap unchanged; no new export). **New Files-that-change row:** `mobile/lib/useWebDialog.web.ts` (mod, exactly R47). `QueueScreen.tsx`, `BottomSheet.tsx`, native `useWebDialog.ts` unchanged. Tester appends `useWebDialog.web.test.ts` cases (7)–(11). No existing-test edit. **Risk 4 gains F-g:** re-check RNW `ModalFocusTrap` unmount restore on upgrade. If one builder attempt doesn't clear `staff-cancel` l.155/l.185 → back to the architect with the job log.

### 2026-12-24 — tester: B3 R46/R47 tests (red)
- **Read:** rulings R46–R47 (ac548e7), `webProps.ts`/`.web.ts`, `useWebDialog.web.ts`, `ReasonPicker.tsx`, the existing `webProps*.test.ts`, `useWebDialog.web.test.ts` (1)–(6), `ReasonPicker.test.tsx`.
- **Produced (`test:` b91714f; existing cases unchanged; B3 e2e cases unchanged):**
  - R46 jt: `webProps.test.ts` + native `webCheckboxProps` = the shared frozen `{}` (both `checked`, no keys/symbols, spread adds nothing, `onToggle` never called); `webProps.web.test.ts` + exactly `{ 'aria-checked', onKeyDown }`, `aria-checked` true/false, Space (`' '`, `'Spacebar'`, nativeEvent first) → `preventDefault` + `onToggle` once, Enter/Tab/arrows/a/Escape → nothing; `ReasonPicker.test.tsx` + native case: no chip has `aria-checked`/`tabIndex`/`dataSet`/`onKeyDown` before or after a choice, `accessibilityState.checked` still set.
  - R46 st, approved aligned existing-test edit #2: `web-app-source.test.ts` l.154 export list → exactly the 8 names (+ `webCheckboxProps`). Only existing-assertion change.
  - R47 jt: `useWebDialog.web.test.ts` (7) a dialog closing under a newer top dialog does not restore its `before`, focus stays on the top title; (8) last dialog closes → `before` restored if still in the page, nothing if removed; (9) on top: `focusin` outside → title focused, inside → nothing; (10) on top: `focusout` with `relatedTarget` null → title focused in the next frame (not before), `focusout` to an inside control → nothing; (11) only the top dialog guards, and no `focusin`/`focusout` listener is left after all close. Stand-in `FocusDocument` (subclass, appended) adds focus events, `body` and a removed-nodes `contains`.
- **Local (L-9):** the 4 suites 11 failed / 75 passed (every new case red except the (8) and ReasonPicker native guards, green on arrival); scripts `web-app-source` 5 failed (l.154 list + the 4 B3 R12/R12B); mobile `tsc` 0, eslint 0, `test-pitfalls` 14/14.
- **Red: ci 51592476160 (head b91714f), `unit` job 159461105381:** mobile 11 failed / 1088 passed (the scripts step is skipped after the mobile failure; its 5 reds proven locally above):
  - `webProps (native) — webCheckboxProps` ×2 and `webProps.web — webCheckboxProps` ×5 — `webCheckboxProps` undefined / not a function.
  - `useWebDialog.web` (7) — the closing lower dialog focuses its `before` ("⋯") · (9) no `focusin` guard (title not focused) · (10) no `focusout` guard · (11) the top dialog does not fix a focus escape.
  - `web-app e2e` not waited for (B3 reds recorded in 51585439708).
- **testIDs:** none new.
- **Next:** builder B3 rows incl. R46/R47; verifier reads reds 51585439708 and 51592476160 after the green run.

### 2026-12-24 — builder: B3 rows + R46 + R47 (attempt 1) — `Blocked - needs architect` (staff-cancel l.185, R47 rule)
- **Read:** CLAUDE.md, architecture.md (D-55, D-71, Test paths), this file (B3 box, Files that change B3 rows, B0 line table, rulings R46–R47, tester handoffs 3c753b9/a707fea/e93cd00 and b91714f/d9f1e1c), plan.md W-1..W-6; `CancelSheet.tsx`, `NotServedScreen.tsx`, `app/queue/not-served.tsx`, `ReasonPicker.tsx`, `webProps.ts`/`.web.ts`, `useWebDialog.web.ts`, `BottomSheet.tsx`, `QueueScreen.tsx` (`openCancel`), the new jt/st cases, `staff-cancel.spec.ts` l.155/l.185, `test-utils/staff.ts` (`openCancelSheet`, `waitFocusOn`); RNW 0.21.4 `Pressable`, `PressResponder` (keyboard press fires on the document `keyup`, target must still be the focused element), `Modal/ModalFocusTrap`.
- **Produced (`build:` aaa0910; 7 source files, no test path, no testID, no `lib/queue.ts`/`useQueueAction.ts` change):**
  - `CancelSheet.tsx`: one import line; R12 `{...webHiddenProps()}` on the "☐/☑" (295) and "!" (312) glyphs; R46 `toggleRefund` (same `phaseRef.current === 'idle'` guard, now also the `onPress`) + `{...webCheckboxProps({ checked: refund, onToggle: toggleRefund })}` on the checkbox Pressable. Request body/idempotency/copy untouched.
  - `NotServedScreen.tsx`: `webHiddenProps` import after `lib/theme`, `WebRefreshButton` import; `<WebRefreshButton label="Refresh list" onPress={() => void onPullRefresh()} />` as the last child of the Back header row; R12B spreads on 210, 297, 332, 352.
  - `app/queue/not-served.tsx`: `useWebTitle('Not served · Wellness Pass')`, unconditional, after the state hooks.
  - `ReasonPicker.tsx` (R46): `useId` in the react import, `webRadioProps` import, `groupId`, `selectedIndex = chips.findIndex(c => c.checked)`, `map((c, i) …)`, spread `webRadioProps({ groupId, index: i, selectedIndex, count: chips.length, onSelect: (j) => chips[j]!.onPress() })` (the chip handlers already ignore presses while disabled).
  - `webProps.ts` / `.web.ts`: `webCheckboxProps({ checked, onToggle })` — native the shared frozen `NONE`; web `{ 'aria-checked': checked, onKeyDown }`, Space/`Spacebar` (nativeEvent first) → `preventDefault` + `onToggle`, other keys untouched.
  - `useWebDialog.web.ts` (R47): module-level `openDialogs` stack; capture `focusin` outside the top dialog → title; capture `focusout` with null `relatedTarget` → next frame, if the active element is null/body/outside → title (frame cancelled on close); cleanup leaves the stack and restores `before` only if in the page and (stack empty or `before` inside the new top); R35 Escape/keyup and the Tab trap unchanged; no new export.
- **Local (L-9):** lint 0, typecheck 0, `pnpm --filter @wp/mobile test` 69 suites / 1099 pass (incl. the 11 native suites, `CancelSheet`, `NotServedScreen`, `ReasonPicker`, `useWebDialog.web` (1)–(11), `webProps*`), `scripts/tests/run.sh fast` 293/293.
- **CI ci 51599783641 (head aaa0910, attempt 1, not re-run): every job green except `web-app e2e` (job 159485713368): 329 passed / 3 failed / 20 skipped.**
  - Cleared: unit reds (R12/R12B, l.154 list, webCheckboxProps, useWebDialog (7)–(11)); `staff-cancel` l.155 UX-AC-W3 dialog (chromium, desktop ✓; WebKit skipped by design); Not served (l.288), already-refunded (l.347), parity, recovery, guest; `a11y` Not served + cancel/refund sheets (F-6 fixed).
  - **Still red: `staff-cancel.spec.ts:185` "reason picker by keyboard", all three projects** — `waitFocusOn` title now passes (R47 works for the title), then after `chip.focus()`+Enter and `primary.focus()`+Enter, `getByText('Token 001 cancelled.')` never appears (15 s).
- **Blocked - needs architect (rule in R47: one builder attempt).** Diagnosis [Likely, not provable from the log; artifacts are not downloadable here (blob host refused by the proxy)]: focus is taken off the chip/primary *after* the title focus, by timers outside the hook: (1) the menu sheet's RNW `ModalFocusTrap` unmount, at the end of its slide animation (~300 ms), calls `UIManager.focus(lastFocusedElementOutsideTrap)` = "⋯"; the cancel sheet's own `ModalFocusTrap` (`focus` capture) and R47's `focusin` guard then move focus to the cancel sheet (R47: the **title**); (2) both `BottomSheet` 150 ms timers (menu sheet's return focus to "⋯" → guard → title; the cancel sheet's own title focus). Either moves focus from the chip/primary to the title between the test's `focus()` and its Enter, so RNW's keyup press (target must be the focused element) never fires or lands on the title: no reason chosen → validation, no POST. The R47 contract "focus escape → **title**" itself causes the steal in case (1).
  - Options for the architect: **(a, recommended)** the guard returns focus to the last element inside the top dialog that received `focusin` (if still in the page and inside), else the title — needs tester edits of `useWebDialog.web.test.ts` (11) (currently pins `b.title.focus` after `b.control` had focus) and a contract change; (b) keep the R47 contract, and additionally ignore the outside focus that a closing lower dialog's `ModalFocusTrap`/`BottomSheet` restore produces (e.g. a short "settle" window after a lower dialog closes during which outside `focusin` re-focuses the previously focused inside element) — same test question; (c) `BottomSheet`: skip the return-focus timer when another dialog is open, and skip its title timer if focus is already inside the sheet (file outside R47's row); (d) tester: wait ≥ 400 ms / for the menu sheet's DOM to leave before focusing the chip (test-only; does not fix a real keyboard user typing fast).
- **Deviations from plan:** none (all edits are inside the B3 rows + R46/R47 rows).
- **State:** B3 box not ticked. Build commit aaa0910 pushed; red only on l.185 ×3. 1 of 3 fix attempts used; no further attempt per R47.
- **Assumptions:** [Certain] request path byte-identical (parity and recovery cases green, `useQueueAction.ts`/`lib/queue.ts` untouched); [Certain] native output unchanged (jest native suites green; all helpers native-frozen `{}`); [Likely] the diagnosis above; [Uncertain] which of (1)/(2) dominates.
- **Next:** orchestrator → architect with job 159485713368 (run 51599783641) for a ruling on l.185 (options a–d); then tester (if (a)/(b)/(d)) and builder attempt 2.

#### orchestrator · architect ruling R47b (B3) · 2026-12-24 (recorded; owner default)
- R47's builder attempt (aaa0910, ci 51599783641, `web-app e2e` 159485713368): l.155 and all units green; `staff-cancel.spec.ts:185` red in all 3 projects (Enter on a reason chip lost: the closing menu's RNW `ModalFocusTrap` unmount restore pulls focus out and R47's "outside → title" moves it off the chip before keyup).
- **R47b:** `useWebDialog.web.ts` only — each open-dialog entry records `last` (the last focused element inside it while on top); escaped focus (`focusin` outside, or `focusout` to body next frame) returns to `last` if it is still in the page and inside the dialog, else the title. Stack, `before` restore, Tab trap and R35 unchanged; no new export. The R47 row becomes "R47 + R47b"; no new row. Tester (same step, own new cases): change the R47 "outside → title" case to "→ last inside control (title if none)"; add: removed last control → title; focusout-to-body → last control next frame; a non-top dialog records/moves nothing. e2e unchanged; l.155 and l.185 must pass in all 3 projects. If l.185 is still red after one attempt: builder records focus at keydown/keyup (local trace only) and returns to the architect.
- Process: to save a CI round, the tester's R47b unit changes are proven red locally (L-9) and pushed together with the builder's attempt 2; the green run of that push is the evidence, the e2e red of record stays 51599783641.

### 2026-12-24 — builder: B3 R47b (attempt 2 of 3) — still `Blocked - needs architect` (staff-cancel l.185)
- **Read:** ruling R47b (010661d), tester's R47b cases (167e2a8: (9), (11) changed in the same step, (12)–(14) added), `useWebDialog.web.ts`.
- **Produced (`build:` 71845fd; `apps/mobile/src/lib/useWebDialog.web.ts` only):** each open-dialog entry gets `last: Node_ | null`; a capture `focusin` inside the top dialog records `entry.last = e.target`; an escape (`focusin` outside, or `focusout` to nowhere → next frame) calls `refocus()`: `last` if it is not the title, still in the page and inside the dialog (try/catch), else the title. Stack, `before` restore, Tab trap, R35 unchanged; no new export.
- **Local (L-9):** lint 0, typecheck 0, mobile jest 69 suites / 1102 pass (incl. `useWebDialog.web` (1)–(14)), `scripts/tests/run.sh fast` 293/293.
- **CI ci 51605070705 (head 71845fd; carries 010661d + 167e2a8; attempt 1, not re-run):** all jobs green except `web-app e2e` (job 159503805585): 329 passed / 3 failed / 20 skipped — again only `staff-cancel.spec.ts:185` in chromium, webkit and desktop, the same assertion as before (l.203 `Token 001 cancelled.` not visible in 15 s after Enter on the chip and Enter on "Cancel visit"). l.155 and the rest of B3 stay green; the unit job proves the tester's R47b cases green.
- **No local focus trace:** e2e cannot run in this workspace (D-08: no local Supabase stack), so per R47b I stop. Open questions for the architect [Uncertain, not proven from the log]: (1) the cancel sheet's own `BottomSheet` 150 ms title timer (`focus(titleRef.current)` through the R8 shim) moves focus from the chip to the title **inside** the dialog, which R47b does not treat as an escape, so it can still land between `chip.focus()` and Enter's keyup; (2) whether any POST was sent at all is not asserted before l.203 (a trace of `posts.list.length`, `document.activeElement` at keydown/keyup and the ReasonPicker value would separate "chip press lost" from "primary press lost" from "request sent but toast missing"). A tester-run diagnostic (a temporary trace in a throwaway branch run) is the only way to get it from CI.
- **Process note (L-8 slip):** I pushed 71845fd while ci 51603665095 (head b7135d1, my previous handoff commit) was still running; GitHub concurrency cancelled it (functions/e2e/volume jobs cancelled). It was not evidence for anything; recorded here.
- **Deviations from plan:** none.
- **State:** B3 box not ticked. 2 of 3 fix attempts used.
- **Next:** orchestrator → architect with job 159503805585 (run 51605070705) and the open questions above.

### 2026-12-24 — tester: B3 l.185 timing adjustment (owner decision) + diag trace removed
- **Read:** diag run ci 51614664546 (`web-app e2e` job 159535397821, head 3901210): while the token's menu sheet is still animating out (~0.3 s, two `role=dialog`), `chip.focus()` has no effect (focus fight between the closing menu's RNW `ModalFocusTrap` and the cancel sheet / R47b guard); once the menu has gone, keyboard focus and Enter work; mouse cancel works in all 3 projects (one cancel POST, 200, toast).
- **Owner decision (24 Dec ~21:25 IST):** the instant-press focus fight during the menu exit is an R1.1 follow-up; the test is adjusted so it still proves keyboard-only cancel works.
- **Produced (`test:`, `apps/web/e2e/web-app/staff-cancel.spec.ts` only):**
  - "reason picker by keyboard" (my own test, same step B3): timing-only change — after the title focus, wait until exactly one dialog is open and it is `Cancel token <nnn>?` (`toHaveCount(1)` + named dialog visible) before focusing the chip; one-line comment cites the owner decision. Every assertion unchanged (exactly one POST, body reason "Ordered by mistake", `refund:false`, toast, visit `cancelled/staff_cancelled`, ledger only the debit).
  - Temporary diag trace from 3901210 removed (capture listeners, `[diag` logs, try/catch wrapper); the file equals 3901210^ plus the wait and the control test.
  - The mouse control kept as a normal test (no `@diag` tag): "cancel by mouse: click "Ordered by mistake", click "Cancel visit" → toast; visit cancelled" (toast + visit status, as in the diag control).
- **Local:** eslint 0 on the spec, `apps/web` tsc 0.
- **R1.1 follow-up:** keyboard press within ~0.3 s of opening the cancel sheet from the token menu is lost (menu ModalFocusTrap exit vs R47b guard); fix by deferring the cancel sheet's focus until the menu dialog has left.
- **Assumptions:** [Certain] the change is timing-only, no assertion weakened; [Likely] green in all 3 projects (diag run showed keyboard works once the menu has left).
- **Next:** CI run of this commit = B3 green candidate → verifier.

#### verifier · B3 · 2026-12-24
- Read: 3c753b9, a707fea, b91714f, aaa0910, 167e2a8, 71845fd, 3901210, c6c1a1f; reds 51585439708 (`unit` 159437776245, `web-app e2e` 159437776421), 51592476160 (`unit` 159461105381), R47b unit red reproduced locally (167e2a8 vs aaa0910), e2e red of record 51599783641 (159485713368); green ci 51623827934 on c6c1a1f.
- State: PASS (orchestrator records). Only approved edit #2 (l.154, 8 names); same-step changes limited to the tester's own new B3 cases; c6c1a1f = owner-approved wait (24 Dec ~21:25) + mouse test, diag trace fully removed, no assertion removed (the keyboard test never asserted chip focus/aria-checked). Credits: refunds only via real `queue-action`, exactly one +1 refund + notes + audit, recovery same key, guest none, pool members at `e2e-tmp-*` only. Builder files ⊆ B3 + R46/R47 rows; request path unchanged; native unchanged; green attempt 1 (web-app e2e 335/0/20).
- Process: builder L-8 slip (71845fd during 51603665095, cancelled; not evidence). Nits for the tester: one-line record of the R47b red cases (167e2a8) at the next handoff; `pinLoginBudget.prepare(7)` → 8 in staff-cancel.spec. Local-only QueueScreen jest timeout under parallel load (passes alone; CI green) — not a B3 defect.
- R1.1 follow-up: keyboard press within ~0.3 s of opening the cancel sheet from the token menu is lost (menu ModalFocusTrap exit vs R47b guard).
- Next: B4 (tester red in progress).


### 2026-12-24 — tester: B4 tests first (single; Queue Sign out, idle on the Queue, bare `click` as idle input), red confirmed
- **Read:** plan-14B B4 box, R21/R22/R26/R27/R28, P-B4; `webPlatform.web.ts` `installIdle()` (l.326 event list); `WebQueueBar(.web).tsx`; S10/S15a/S15b/S15c idle tests; `test-utils/staff.ts`, `signin.ts`, `session.spec.ts` (W9 pattern).
- **Produced (`test:` 5af6fa8, 431832e, 9205147; append-only, no existing assertion changed):**
  - `apps/mobile/src/lib/webPlatform.web.test.ts`: new describe "14-B B4 … R26 a bare click is idle input" (3 cases): `click` registered on window capture + passive; a bare `click` writes `wp_last_input_at` = now; staff with a bare click at 29 min → no sign-out at 30:30, sign-out at click + 30 min, reason `idle`.
  - `apps/mobile/src/components/web/WebQueueBar.web.test.tsx`: new describe "14-B B4 … Sign out only with onSignOut" (2 cases): with `onSignOut` one `queue-signout-button` (role button, label "Sign out", text "Sign out", minHeight ≥ 48) beside Refresh; a press calls `onSignOut` once, never `onRefresh` (and vice versa). Without `onSignOut`: already pinned by B2.
  - `apps/web/e2e/web-app/idle.spec.ts`: new describe "web Queue Sign out and idle on the Queue (14-B B4 …) @desktop" (4 cases; all three projects; pool staff at a fresh throwaway centre; `pinLoginBudget.prepare(4)`; `deactivateThrowawayCenters` afterAll): (1) 28-min dialog with focus on its title + Stay resets; (2) 30 min → idle line, key gone; (3) `queue-signout-button` (text/name "Sign out", role button, ≥ 48 px) → Sign in, empty phone, no info line, never "Your access changed" or the idle line, key gone, every `/auth/v1/logout` scope=local, other tab follows, back (from `/queue/not-served` history) shows Sign in with no flash of the centre name (W9); (4) in-flight Start (R26) with the `queue-action` POST delayed 3 s by `page.route` → "Mark ready" once, exactly 1 POST, still signed in at click + 3 min (past the old deadline), warned at click + 28:30, signed out with the idle line at click + 30:30; visit ended in `finally` (cancel, no refund). Only existing-line change: the three import lists at the top of idle.spec.ts gained names (no assertion).
  - Same-step fixes to my own new case/describe: 431832e — the in-flight route used a glob that missed supabase-js's `?forceFunctionRegion=` query (run 51628192491 showed `posts` 0 = wrong-reason fail), now the regex used by staff-cancel.spec; 9205147 — `@desktop` tag so the laptop project runs the cases (P-B4, owner "keep all three sizes").
- **Local (L-9):** mobile jest 69 suites: 5 failed (exactly the 5 new B4 unit cases) / 1102 passed; eslint 0 on the 3 files; `pnpm typecheck` 0; `node --test scripts/tests/test-pitfalls.test.ts` 14/14.
- **Red of record: ci 51635400818 (head 9205147; attempt 1, not re-run):**
  - `unit` job 159604836249: 5 failed / 1102 passed —
    - B4 webPlatform "a click listener is registered … capture + passive": 0 `click` listeners (no listener in `installIdle`);
    - B4 webPlatform "a bare click … writes wp_last_input_at": 0 writes (no listener);
    - B4 webPlatform "staff: a bare click at 29 min …": stored last input stays T0 (click not input);
    - B4 WebQueueBar "with onSignOut: one Sign out button …": no element `queue-signout-button`;
    - B4 WebQueueBar "pressing Sign out calls onSignOut once …": no element `queue-signout-button`.
  - `web-app e2e` job 159604836420: 344 passed / 3 failed / 20 skipped — only `idle.spec.ts:501` "queue-signout-button: …" in chromium, webkit and desktop, at l.524 `getByTestId('queue-signout-button')` not found (the bar has no Sign out yet). Green on arrival as planned: l.459, l.483 (idle on the Queue) and l.558 (in-flight) in all 3 projects.
  - Earlier runs, not evidence: 51628192491 (in-flight case wrong-reason fail, fixed in 431832e), 51631977744 (no desktop coverage yet; same reds otherwise).
- **testIDs for the builder:** `queue-signout-button` — the "Sign out" `Pressable` in `WebQueueBar.web.tsx` (the Queue's second header row, staff Queue screen); role button, `accessibilityLabel` "Sign out", its own Text "Sign out", minHeight ≥ 48. No other ID.
- **Plan deviation (recorded):** the in-flight Start click is at 27:45, not 29 min: the 28-min idle dialog is modal, so a Start click at 29 min would hit the dialog; 27:45 keeps the intent (the old deadline passes after the click, the click is the last input).
- **Assumptions:** [Certain] reds are for the stated reasons (no `click` listener, no Sign out in the bar); [Likely] the sign-out case goes green once the builder adds the button and `StaffHome` passes index's `onSignOut` (R22); [Uncertain] the "overlapping act()" console warning seen locally only when both red unit files run in one jest invocation (absent on HEAD, absent per file); expected to vanish when green.
- **Next:** orchestrator applies the `mobile-e2e` label (R28), then builder: the B4 rows + `queue-signout-button`.

### 2026-12-24 — builder: B4 (single; Queue Sign out, idle on the Queue, bare `click` as idle input) — Blocked - needs tester
- **Read:** plan-14B B4 box, R22/R26/R28, Files that change (B4 rows); tester handoff 8dfe35d; `WebQueueBar(.web).tsx`, `QueueScreen.tsx` (Props, `QueueWorkspace`), `StaffHome.tsx`, `index.tsx` `signOut` (l.114: `noteUserSignOut()` → `signOutLocal()`), `webPlatform.web.ts` `installIdle()`.
- **Produced (`build:` commit, local, not pushed):**
  - `webPlatform.web.ts`: `'click'` appended to the `installIdle()` event list (the one token; same capture + passive opts).
  - `WebQueueBar.web.tsx`: "Sign out" `Pressable` (`testID="queue-signout-button"`, role button, label "Sign out", own Text, minHeight 48, green text as HomeScreen) only when `onSignOut` is given; it only calls `onSignOut`. Native `WebQueueBar.tsx` unchanged (null).
  - `QueueScreen.tsx`: `Props.onSignOut?`, destructured in `QueueWorkspace` and passed to `<WebQueueBar>`; nothing else.
  - `StaffHome.tsx`: `onSignOut={onSignOut}` on `<QueueScreen>` (index's solicited path, R22; no new auth code; `lib/queue.ts`/`useQueueAction.ts` untouched).
- **Local:** `pnpm lint` 0; `pnpm typecheck` 0; `scripts/tests/run.sh fast` 293/0; mobile jest 69 suites: 1 failed / 2 tests failed / 1105 passed. The 3 B4 webPlatform cases pass; the 2 B4 WebQueueBar cases **pass when run alone** (`-t B4`) and when run after B2 cases 1–2 (`-t "exports exactly|renders one|B4"`: 4 passed), but **fail after the existing B2 case "each press calls onRefresh exactly once"** (`-t "each press|B4"`: B4 both fail, "Unable to find an element with testID: queue-signout-button").
- **Blocked - needs tester:** `WebQueueBar.web.test.tsx` B2 case "each press calls onRefresh exactly once" calls `fireEvent.press` without `await` (RNTL 14.1.0: `fireEvent` is async/act-wrapped). It logs "You seem to have overlapping act() calls" 3× even on HEAD 8dfe35d (B2 alone), and the leaked act scope leaves the next renders in the file uncommitted, so the B4 describe cannot find any element whatever the component renders. The B4 case "pressing Sign out…" has the same unawaited `fireEvent.press` pattern. Options for the tester (test paths, not mine): (a) `await fireEvent.press(...)` in the B2 press case and the B4 press case (an edit to an existing B2 assertion line, needs the approved-edit list); (b) move the B4 describe into its own file; (c) other ruling. The component and the e2e are unaffected.
- **Not pushed:** ci 51638468119 and android-e2e 51638538578 (label run on 8dfe35d) were in flight (L-8), and a push now would be a known-red unit run.
- **Deviations from plan:** none (edits only in the four B4 rows; testID exactly as listed).
- **State:** B4 box unticked; build commit local on `feat/14-web-app-b` (worktree wp-14b), on top of 8dfe35d.
- **Assumptions:** [Certain] the 2 unit failures are caused by the unawaited B2 press (reproduced by `-t` subsets); [Likely] once the test awaits its presses, unit is green with this build unchanged; [Likely] `idle.spec.ts:501` goes green (button present, StaffHome passes index's `signOut`); [Uncertain] android e2e (native diff = one optional prop passed to a null component).
- **Next:** tester fixes the B2/B4 press cases (await or split), then builder pushes (build + this entry) when no run is in flight and watches ci + android-e2e.

### 2026-12-24 — tester: B4 approved edit #3 (await async `fireEvent.press`)
- **Read:** builder handoff c162739 (Blocked - needs tester), orchestrator ruling (edit #3).
- **Produced (`test:`, local only, not pushed):** `WebQueueBar.web.test.tsx` 4 lines: `await` before `fireEvent.press` (B2 l.51, l.53; B4 l.92, l.95); this file's approved-edits list gains #3. No assertion changed; the B2 case still counts presses exactly (1 after the first, 2 after the second).
- **Local on be45769 + this commit:** WebQueueBar files 8/8 pass, no "overlapping act()" output; full mobile jest 69 suites / 1107 tests passed.
- **Next:** orchestrator pushes the head after ci 51638468119 and android-e2e 51638538578 finish; that green run is B4's (and, with the label, B5's) evidence.

#### verifier · B4 + B5 · 2026-12-25
- Red: ci 51635400818 on 9205147 (`unit` 159604836249: 5 B4 failures; `web-app e2e` 159604836420: idle.spec:501 ×3) — right reasons (re-checked locally that the WebQueueBar red came from the missing button, not the act() leak). Non-evidence runs 51628192491, 51631977744, 51638538578 (cancelled).
- Green: ci 51642574550 on 0466769 (all 12 jobs, attempt 1; web-app e2e 347/0/20) and android-e2e 51642574574 (26/26 FULL, attempt 1, `#44 summary: flows=26 failed=0 phone_input=0 crash_anr=0 relaunch=0 settle_timeout=4`); both on `refs/pull/152/merge` with main 6d6d74a. B5 = reading of this run (R28).
- State: PASS (orchestrator records). Builder be45769 exactly the four B4 files; Sign out = index's `noteUserSignOut()` + `signOutLocal()` (scope local); approved edit #3 only; in-flight Start at 27:45 still proves the case.

#### reviewer · B6 · 2026-12-25
- No Blocking finding (owner cut-off 24 Dec 09:33). Follow-ups: F-1 stacked dialogs — `useWebDialog.web.ts` `onKey` lacks an `onTop()` guard (Escape closes both; Tab can stick under the idle dialog; mouse works, 30-min sign-out still fires) → architect ruling + 2 tests; F-2 keyboard press within ~0.3 s of the cancel sheet (owner decision 24 Dec); F-3 R30 doc copies (spec §3.14, ux §4, architecture release-checklist "counter laptop" + D-71 wording, R42 note in spec §3.12 R10); F-4 approved-edit list lacks #2 here (recorded in R46 and the PR); F-5 R27 rows to be marked vetoed (owner kept all three sizes); F-6 0466769 edited the approved-edit list under a `test:` prefix (noted).

#### orchestrator · B7 merge · 2026-12-25 00:41 IST
- Merged PR #152 at 0466769 (merge commit 264e9ec) under fast-track pre-approval: full green incl. android, verifiers PASS, reviewer no Blocking, approved edits #1–#3 listed in the PR, no regression in flight, outside the pause windows. Dev deploy 51650433666 green (web app deployed to `wellnesspass-app-dev`). B8 proof: dev regression dispatch 51651099603 (pending).

#### orchestrator · B8 proof + B9 close-out · 2026-12-25
- First dispatch 51651099603 (264e9ec) failed only the hosted web-app e2e: the fixed host `wellnesspass-app-dev.vercel.app` still served the 14-A preview (dev/staging deploys are previews and the web-app step never moved the host). Fix-forward PR #154 (tests d8efbde incl. approved aligned edit to case 18, case 20; build 731e40a; verifier PASS; reviewer no Blocking) merged as acb0b05; dev deploy 51717856230 green (alias step fail-closed, passed).
- **B8 proof: dev regression dispatch 51718475689 on acb0b05 — all green** (functions, hosted CORS, web e2e, web-app e2e incl. the 14-B staff specs, timing gates, reconciliation, android 26/26).
- 14 complete (14-A #147 + #151, 14-B #152 + #154). Follow-ups recorded in the roadmap Later line.


### 2026-12-25 — architect: R30 doc copies (wording only; docs PR `docs/r30-wording`)
- **Read:** CLAUDE.md, architecture.md (D-71, release checklist "from 14"), this file (R18–R30, R42–R47b, B6 F-3..F-5), spec.md §3.12, §6.3, §6.8, T6, T10, Risks, 14-A/14-B split; ux.md §2, §4; roadmap.md Later.
- **Produced:**
  - `arch:` spec.md: new §3.14 "14-B web rules" (R18–R26, R42–R47b, copied from this file; plan-14B wins if they differ); a note in §3.12 R10 for the R42 exception; §6.3 renamed "Shared counter device idle timeout", with `click` added to the input list (R26); §6.8 counter laptop, no wake lock (R18); T6 bullet (R26); T10 item 6 (l.154, approved edits #1–#3); the 14-B split bullet (laptop plus one second browser engine); R-8 (OD-5 decided); the UX-flows open item marked decided; a header note.
  - `arch:` architecture.md: release checklist "from 14" now says "pilot counter laptop's browser (OD-5)" and "on the shared counter laptop"; D-71 accepted risk now says "a shared counter device"; an Updated line in the header. Lock: lent to this PR for wording only (owner 25 Dec ~12:45 IST) and returned at its merge.
  - `arch:` this file: Approved-edits heading marked ruled, with #2 added (B6 F-4); R27 rows marked vetoed by the owner 24 Dec (B6 F-5).
  - `design:` ux.md §4: laptop restatement copied from R21/R18 only, marked "designer review pending". §2 is not edited.
  - `plan:` roadmap.md: the three owner deferrals (R43 tab label copy, 11-B N-7 guest Ready cancel copy, R42 Queue heading levels) moved to Later as "after R1.1 (owner 25 Dec)".
- **State:** docs only; no decision, code or test changed. B1 R30 copies done once this PR merges.
- **Assumptions:** [Certain] every copied rule matches its source in this file. [Likely] "laptop + second engine" in R30 means one second browser engine, with the device not named; the spec says only that. [Uncertain] the designer may reword the ux §4 draft.
- **Next:** the designer reviews the ux §4 draft; the verifier checks the copies against R18–R47b (trivial lane); the owner merges, as for every docs PR.
