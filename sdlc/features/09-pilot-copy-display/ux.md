# UX: 09 pilot copy and display (combo wording, visit-card clock, TV header)
Status: **draft** (designer, 21 Dec 2026) · Feature: 09-pilot-copy-display · Release: R1.1
Inputs: approved intent (owner 21 Dec 18:45 IST: O-1 (b), O-2 (a), O-3 (a), O-4 (a), O-5 (a), O-6 as recommended, O-7 verbatim), `sdlc/product/references/ui-reference.md`, 06 spec "UX flows & screens" (TV board), current code on `feat/09-pilot-copy-display`.
This file is the UX section of the 09 spec. The architect copies or links it into `spec.md`; the technical sections (the `tv_center(slug)` read, migration, grants) are the architect's.

## 0. Rules for this feature
1. **The owner's string is verbatim.** `Tea + Shake Combo - 1 Credit`: plus sign U+002B, hyphen-minus U+002D, one space on each side of both; capital T, S, C, C. It stands alone as one text element (the **price line**). It is never joined to other words in the same element, so tests can match it exactly (O-7).
2. **No copy calls tea free or prices the shake alone.** The words "free" and "shake credit" leave every member, staff and console string listed in §1. The ledger is unchanged (one −1 debit per member visit, D-03/D-45). Only words change.
3. **Times are IST by fixed offset** (UTC + 05:30, no `Intl`, no device time zone), as `LedgerList.tsx` does today. Mobile clock source = the phone clock (O-3 (a)). TV clock source = the server-corrected time already used by `tv-clock` (D-61).
4. **A ticking clock never talks.** No live region, no announcement, and no accessibility label that changes every second (§2.6).
5. **The TV header grows sideways, not down.** Header stays 7vh; 6 token rows per column, 8vh tokens and every other TV size are unchanged (`TV_ROWS_PER_COLUMN` = 6).
6. **TV state words are not changed here.** "Waiting", "Preparing", "Ready – please collect", "Served" stay; feature 11 changes them later. 09 touches the TV **header and title only**.

## 1. Copy changes (old → new, verbatim)
`{center}` = the center's name as today. `—` in the old column is U+2014 as in the code today. Every new string below is exact.

| # | Screen / file | Old (exact) | New (exact) | Notes |
|---|---|---|---|---|
| C1 | Member wallet hero, `MemberWallet.tsx:299` | `Tea is free. Each shake uses 1 credit.` | `Tea + Shake Combo - 1 Credit` | Same place and style (`heroSmall`, inside the green hero). Hero accessibility label unchanged (§1.2). |
| C2 | Confirm center, `ConfirmCenterScreen.tsx:198` | `Tea is free. Your shake uses 1 credit from {center}.` | `Tea + Shake Combo - 1 Credit` | Same place (under the balance card, above Continue). The center is already the screen header and in the balance line `<n> shakes left at {center}`, so the line does not repeat it. Accessibility label §1.2. |
| C3 | Order, shake group heading, `OrderScreen.tsx:392` | `Shake (uses 1 credit)` | `Shake` | The `heading` prop becomes `Shake` (same as the group `label`). |
| C4 | Order, summary tea line, `OrderScreen.tsx:402` | `{tea} · {temperature} — free` | `{tea} · {temperature}` | e.g. `Ginger · Hot`, `Surprise me · Hot`. |
| C5 | Order, summary shake line, `OrderScreen.tsx:403` | `{shake} — 1 shake credit` | `{shake}` | e.g. `Vanilla`. |
| C6 | Order, summary price line (new element, after C5, complete order only) | — | `Tea + Shake Combo - 1 Credit` | Bold (`fontWeight 700`), ink, 16. Not shown while the choice is incomplete (the muted "Choose…" line stays as today). Accessibility label §1.2. |
| C7 | Order, card text, `OrderScreen.tsx:411` | `1 shake credit will be used at {center}.` | `1 credit will be used at {center}.` | Below the divider, unchanged position. |
| C8 | Visit status, active/completed, `VisitStatusScreen.tsx:353` | `1 shake credit used at {center}.` | `1 credit used at {center}.` | |
| C9 | Visit status, cancelled + refunded, `VisitStatusScreen.tsx:335` | `1 shake credit was returned to your balance at {center}.` | `1 credit was returned to your balance at {center}.` | |
| C10 | Staff cancel sheet, refund checkbox, `CancelSheet.tsx:277` | `Refund 1 shake credit to {name}` | `Refund 1 credit to {name}` | Sub-line `Adds 1 credit back at {center}.` unchanged. |
| C11 | Staff refund sheet, consequence, `CancelSheet.tsx:236` | `Adds 1 shake credit back at {center}.` | `Adds 1 credit back at {center}.` | Now identical to the checkbox sub-line (intended). |
| C12 | Console Record subscription, credits help, `RecordSubscriptionDialog.tsx:212` | `1 credit = 1 shake. Up to 100 per subscription.` | `1 credit = 1 Tea + Shake Combo. Up to 100 per subscription.` | Same `<p>`, same `aria-describedby`. |
| C13 | TV `<title>`, `tv-labels.ts` `title` | `Token board · Wellness Pass` | `Queue · Wellness Pass` | U+00B7 middle dot, one space each side. Static: no center name, no slug (O-5 (a)). |
| C14 | TV h1, `tv-labels.ts` `heading` | `Token board` | `Queue` | |

New strings (no old string):

| # | Where | Text (exact) | Example |
|---|---|---|---|
| N1 | Visit card time row, check-in part | `Checked in {d} {Mon}, {h}:{mm} {am\|pm}` | `Checked in 21 Dec, 10:42 am` |
| N2 | Visit card time row, live clock | `Now {h}:{mm}:{ss} {am\|pm}` | `Now 10:43:07 am` |
| N3 | Visit card time row, spoken label | `Checked in {d} {Month}, {h}:{mm} {am\|pm}` | `Checked in 21 December, 10:42 am` |
| N4 | Price line, spoken label (C1 is not read, see §1.2) | `Tea and shake combo, 1 credit` | — |
| N5 | TV date (`tv-date`) | `{Ddd} {d} {Mon}` | `Mon 21 Dec` |
| N6 | TV center name (`tv-center-name`) | the center's `name` from the new read, as stored | `E2E Center` |

Format rules for N1, N2, N5: day without a leading zero (`1`–`31`); month `Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec`; weekday `Mon Tue Wed Thu Fri Sat Sun`; hour 12-hour without a leading zero (`12:05:09 am` just after midnight, `12:00:00 pm` at noon, `9:05:03 pm`); minutes and seconds two digits; `am`/`pm` lower case with one space before it (the app's existing style, `VisitStatusScreen` `clock()`, `LedgerList`). Long month names in N3 as `LedgerList` `MONTHS_LONG`. No year on the card (a visit card from an earlier service day is not shown, 05 AC-32).

### 1.1 Unchanged on purpose (in scope of the grep, not of 09)
- `CancelSheet` `CONSEQUENCE` `Both drinks leave the queue. The credit stays used unless you refund it.` — already combo-neutral.
- `Cancel visit and refund 1 credit`, `Refund 1 credit`, `1 credit refunded…`, `Refund 1 credit…`, console `Give back 1 credit…` — already say "credit", not "shake credit".
- `CheckInBlocked` `… Tea is served only with a shake order.` — true, does not say free.
- Balance unit `shakes left` / `SHAKES LEFT AT {CENTER}` / `Shakes left after: {n}` and the ledger row label `Shake` for a debit — see owner question Q-2 (recommend unchanged in 09).
- `VisitStatusScreen` `Updated {h:mm am}` / `Last updated …` lines — unchanged (they use the phone's own time zone today; noted, not changed by 09).

### 1.2 Price line and screen readers
- **Confirm (C2) and Order (C6):** the price line is its own Text with `accessibilityLabel` = `Tea and shake combo, 1 credit` (N4), so TalkBack does not read "plus" and "dash". On Order the summary stays plain text in reading order: tea line, shake line, price line.
- **Wallet (C1):** the hero is one accessible element whose label is `{n} shakes left at {center}` and is pinned by ≈ 30 tests; the small line inside it was never read and still is not (status quo, no test change). The price is read on Confirm and Order before any credit is used. Accepted gap [Likely acceptable]; the alternative (appending N4 to the hero label) edits ≈ 30 pinned lines.

## 2. Member visit status: check-in time and live clock on the Tea and Shake cards
### 2.1 Purpose and entry
**Purpose.** The member shows this screen at the counter. The check-in date and time and a ticking clock tell staff at a glance that it is a live screen of today's visit, not a screenshot of an old one (owner item 3).
**Entry points (unchanged):** after an accepted check-in (`/visit`), from the wallet's active-visit link, by deep link (D-51: nothing from params is shown).
**Scope:** member Tea and Shake cards only (O-2 (a)). Staff queue cards get theirs in feature 11. Guest visits have no member screen.

### 2.2 Layout (active visit, cards shown)
Order inside each card, top to bottom (Tea card and Shake card identical in structure):
```
┌──────────────────────────────────────────────┐  paper card, radius 24, 1 px line border, padding 20
│ Tea                            ◐ Being made  │  head row (unchanged)
│ Ginger · Hot                                 │  item (unchanged)
│ Wait for token 0 1 2 …                       │  helper (unchanged, when present)
│ ──────────────────────────────────────────── │  1 px `line` divider, 4 dp above/below (new)
│ Checked in 21 Dec, 10:42 am   Now 10:43:07 am│  time row (new)
└──────────────────────────────────────────────┘
```
- **Time row:** one row, `flexDirection: 'row'`, `flexWrap: 'wrap'`, `justifyContent: 'space-between'`, gap 4 × 12.
  - Left: N1, ink, 14, regular.
  - Right: N2, ink, 14, weight 600, `fontVariant: ['tabular-nums']` so the width does not jump each second.
  - When the two do not fit on one line (narrow screen or large font) the clock wraps to its own line, left-aligned under the check-in text. Neither is truncated or ellipsised; no `numberOfLines`.
- Both cards show the **same** check-in time (it is the visit's `accepted_at`) and the **same** second (one shared tick).
- Nothing else on the screen moves: token block, Done with tea, `1 credit used at {center}.`, `Updated …` line keep their places.

**Colours:** ink `#173b32` on paper `#fffefa` ≈ 12 : 1 [Likely: computed]; divider `line`. No new token. Status still by pill text + glyph (unchanged).

### 2.3 Data and clock behaviour
- **Check-in time** = `my_visits.accepted_at` of the shown visit (already read; no new read, no new column, no extra polling). Formatted IST by fixed offset. It never changes while the visit is shown.
- **Clock** = phone clock, `Date.now()` + 05:30, formatted N2. One timer for the screen (not one per card), every 1000 ms, aligned or not (builder's choice; the shown second must change within 1 s of the real second).
- The timer runs **only while** the screen is focused **and** the app is in the foreground **and** at least one card (or the ended-state time row, Q-1) is shown. On return (refocus, foreground) the clock shows the current time at once (≤ 1 s), not the time it stopped at. No timer exists in loading, first-load error or "visit has ended" states. The timer is cleared on unmount.
- It is independent of the network: it keeps ticking offline (§2.5 Offline).
- Known limit (accepted, O-3): a phone with a wrong clock shows a wrong time; the TV clock (server-corrected) is the cross-check.

### 2.4 Components
- **Reused unchanged:** `OrderStatePill`, `ErrorLine`, `TryAgain`, `OfflineBanner`, `colors`/`radius` from `lib/theme`.
- **Local, not shared:** the time row and the 1 s tick live in `VisitStatusScreen.tsx` (e.g. a local `CardTime` component and a local `useSecondTick(active)` hook). No new shared component.
- **Proposed shared helper (affects overlap with 11):** move the IST fixed-offset parts out of `LedgerList.tsx` into `apps/mobile/src/lib/istTime.ts` (pure, no React: `istParts`, check-in shown/spoken text, clock text) so `LedgerList`, `VisitStatusScreen` and, later, feature 11's staff cards use one formatter. Architect decides; if refused, `VisitStatusScreen` keeps its own copy of the 5-line offset maths. `LedgerList` output must stay byte-identical either way.

### 2.5 States
| State | What shows | Time row | Clock timer |
|---|---|---|---|
| Loading (first read) | `Loading your order…` (unchanged) | none | off |
| First-load error | `We couldn't load your order.` + Try again (unchanged) | none | off |
| No active visit (`visit === null`) | `This visit has ended. Ask at the counter if something's wrong.` (unchanged) | none | off |
| **Active, tea and/or shake open** | token block, Tea card, Shake card (each with the time row), Done with tea when tea is served, `1 credit used at {center}.`, `Updated {time}` | on both cards | on |
| Active, later read failed (online) | as above + `Couldn't update. Last updated {time}.` + Try again (unchanged) | on both cards (check-in time is still true) | on |
| **Offline / stale** | lime `No connection` banner, pills greyed (unchanged), `Last updated {time}` | on both cards | **on** — the clock is the phone's and is correct offline; the greyed pills and `Last updated` line already say the order state may be old. The clock never claims the state is fresh (it is labelled `Now`, not `Updated`). |
| **Completed** (shake served) | `Enjoy your shake!` / `Your visit at {center} is complete.` (no cards, unchanged) | one time row under that block **if Q-1 (a)**; otherwise none | on if Q-1 (a) |
| **Cancelled** | `Your visit was cancelled` + body lines (C9) (no cards, unchanged) | one time row under that block **if Q-1 (a)**; otherwise none | on if Q-1 (a) |
| Placed / §7d notice on top | notice as today; cards below as in Active | on | on |
| App in background / screen not focused | — | — | off; resumes at once on return |
| Visit crosses IST midnight while open | card still shows its own check-in date (e.g. `21 Dec`), clock shows the new time; no special copy | on | on |
| `accepted_at` missing or unparsable (defensive; the column is NOT NULL) | cards as today | time row **not rendered** (no `NaN`, no `Invalid Date`) | off if no time row is shown |

### 2.6 Accessibility (TalkBack)
- The existing card block stays **one** accessible element with its **existing label unchanged** (pinned by Maestro and jest, e.g. `Tea, Ginger, hot, in queue. Wait for token 0 1 2 at the tea counter.`). To keep it unchanged, the card becomes a plain (non-accessible) container holding two siblings: (1) the existing accessible block (head, item, helper; same label) and (2) the time row.
- The **time row** is one accessible element (`accessible`) with the fixed label N3, e.g. `Checked in 21 December, 10:42 am`. It does **not** include the clock. It has no role.
- The **clock Text** is hidden from TalkBack (`importantForAccessibility="no-hide-descendants"` and `accessibilityElementsHidden`). It has no `accessibilityLiveRegion`, the screen never calls `announceForAccessibility` for it, and no accessibility label anywhere on the screen depends on the current second. A focused element therefore never changes its description while it is focused, so TalkBack never re-reads anything because of the tick. (The time of day is available to TalkBack users from the system status bar.)
- Swipe order per card: card block → time row. Then the next card. Focus rules of 04/05 (§0 item 9.5: loading → error → token block once) are unchanged; the tick never moves focus.
- Font scaling: no `maxFontSizeMultiplier` on the time row (it scales fully, unlike the token digits).
- No new touch target.

### 2.7 Mobile width
- At 320 dp and 200 % font the time row wraps into two lines (`Checked in 21 Dec, 10:42 am` may itself wrap; `Now 10:43:07 am` on its own line). Card height grows; the screen scrolls vertically as today; no horizontal scroll; nothing is clipped.

## 3. TV board header (`/tv/<slug>`)
### 3.1 Purpose and entry
Members in the line see which center's queue this is and today's date and time; the center sees its own word, "Queue" (owner items 7, 8, 9). Entry unchanged (06 §1: typed address, bookmark). The TV set-up sheet step 5 ("check it is the right center") becomes simpler: the center name must be in the header.

### 3.2 Layout (≥ 640 px wide, landscape; 1920×1080 and 1280×720)
```
┌──────────────────────────── safe area 90vw × 90vh ─────────────────────────────┐
│ WELLNESS PASS  Queue │ E2E Center                         Mon 21 Dec   10:42  │ 7vh header (unchanged height)
│ Tea                                       Shake                                │ (unchanged from here down)
│ ══════════════════════                    ══════════════════════               │
│   004  ● Ready – please collect             003  ◐ Preparing                   │ 6 rows × 10.5vh, 8vh tokens
```
DOM order and reading order inside `header.tv-header`: eyebrow `Wellness Pass` → h1 `Queue` → center name → date → clock.

| Element | Class / test id | Style (px fallback first, then vh, as 06) |
|---|---|---|
| left group | `tv-brand` | `display:flex; align-items:baseline; flex:1 1 auto; min-width:0;` (so the name can shrink) |
| eyebrow `Wellness Pass` | `tv-eyebrow` | unchanged (lime, 2.8vh, uppercase by CSS, `flex:none`) |
| h1 `Queue` | `tv-heading` | unchanged (cream, bold, 4.5vh, `flex:none`) |
| center name | `tv-center` / `data-testid="tv-center-name"`, a `<p>` | cream, weight 400, `font-size: 32px; font-size: 4.5vh;` `margin-left: 19px; margin-left: 1.5vw;` `padding-left: 19px; padding-left: 1.5vw;` `border-left: 3px solid #c8df85; border-left: 0.4vh solid #c8df85;` `flex:0 1 auto; min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;` When the text is empty: no border and no padding (rule `.tv-center:empty { display:none; }` keeps the element in the DOM but takes no space) |
| right group | `tv-when` | `display:flex; align-items:baseline; flex:none; margin-left: 26px; margin-left: 2vw;` |
| date | `tv-date` / `data-testid="tv-date"`, a `<p>` | cream, weight 400, `font-size: 32px; font-size: 4.5vh;` `margin-right: 19px; margin-right: 1.5vw;` tabular figures |
| clock | `tv-clock` / `data-testid="tv-clock"` | unchanged (`HH:MM`, 24-hour, `--:--` placeholder; pattern `^\d{1,2}:\d{2}$` unchanged) |

- The gap between date and clock is CSS margin (1.5vw), not spaces in the text: `tv-date` text is exactly `Mon 21 Dec`, `tv-clock` text exactly `10:42`. The owner's "Mon 21 Dec  10:42" is the visual result.
- **Width budget at 1280×720** [Likely: estimate, system sans]: safe width 1152 px; eyebrow ≈ 215 px incl. margin; `Queue` ≈ 95 px; right group (`Wed 30 Dec` + gap + `23:59`) ≈ 300 px + 26 px; separator margins ≈ 40 px → ≈ 470 px for the name ≈ 25–27 characters at 4.5vh before the ellipsis. Proportions are the same at 1920×1080. Typical names ("Wellness Centre Pondicherry", 27) fit or lose 1–2 letters; longer names end in `…`.
- **Long name rule:** one line, never wraps, never pushes the date or clock, never changes the header height; cut with a CSS ellipsis at the right edge. The DOM text is always the full name (the ellipsis is visual only). The name is never shortened in code.
- Header height stays 7vh; nothing below it moves; `TV_ROWS_PER_COLUMN` stays 6; UX-AC-19/20 of 06 must still pass.
- **Colours:** name and date cream on ink 10.96 : 1; separator rule lime (decorative). Every TV text stays ≥ 7 : 1 (06 §2d).

### 3.3 Data and timing
- **Date** comes from the same server-corrected time (`nowMs`) as `tv-clock`, IST by arithmetic, no `Intl` (D-61). It is re-rendered by the existing 1 s UI tick only when its text changes, so it flips at IST midnight within 1 s.
- **Center name** comes from the new anon read (O-4 (a), architect: `tv_center(p_center_slug)`, name of an **active** center or null). UX requirements on the read (mechanics are the architect's):
  - read once at start; until it has answered successfully once, retried no less often than each board poll (so a name appears within one interval after the network is back); after a success, re-read with the settings every 10 min (`SETTINGS_REFRESH_MS`);
  - a successful answer with a name → show it; a successful null → show nothing (and remove a name shown before: center deactivated or slug wrong); a failed read → keep whatever is shown (a name or nothing), no error text, no change to `data-state` or the connection line;
  - the name never affects board state, polling, staleness or the starting/stale panels.
- Rendered as a React text child only (escaped), never as HTML. Server HTML and RSC payload hold no center name (D-61; 06 UX-AC-27's "no center name" check on the raw response stays true).

### 3.4 States (06 §5 numbering; only the header changes)
| 06 state | Center name | Date | Clock | Notes |
|---|---|---|---|---|
| Server HTML / before the first client tick | empty (`tv-center-name` present, no text) | empty | `--:--` | no layout jump: empty name and date take no space; the clock stays right |
| S1 Starting | shown as soon as the name read succeeds (may be before the first board read) | shown | shown | panel as today |
| S2/S3/S4/S5 Live | shown | shown | shown | unchanged rows |
| S6 Reconnecting | kept | shown | shown | |
| S7 Stale | **kept** (not time-sensitive, not personal data; tells staff which center's board is down) | shown | shown | rows removed as today |
| S8 Back online | kept / re-read per §3.3 | shown | shown | |
| S9 Fallback (no JS, or never started) | none (the client never ran) | none | `--:--` | header shows `Wellness Pass` + `Queue` + `--:--`; fallback text unchanged |
| S10 Unknown or inactive slug | **none** (read returns null) | shown | shown | identical to S2 apart from the name; an unknown slug and an inactive center render identically to each other. An active center now differs from an unknown slug by its name: the slug→name oracle the owner accepted (O-4) |
| S13 Narrow (< 640 px or portrait) | own line under eyebrow + h1, one line, ellipsis | with clock on the next line | | §3.5 |
| S14 Invalid-format slug | — | — | — | 404 as today (no board) |
| Name read fails, never succeeded | none | shown | shown | board otherwise normal |
| Name read fails after a success | kept | shown | shown | |

### 3.5 Narrow / phone width (06 §5c)
`@media (max-width: 639px), (orientation: portrait)`: `.tv-header { flex-wrap: wrap; }`; `.tv-brand { flex-wrap: wrap; width: 100%; }`; `.tv-center` 18 px, `flex-basis: 100%`, no left border/padding/margin, one line with ellipsis, 4 px top margin; `.tv-when` 24 px, `width: 100%`, `margin-left: 0`, left-aligned on its own line. No horizontal scroll.

### 3.6 Accessibility (unchanged decisions from 06 §6)
- No live region, nothing focusable, `cursor: none`; the name, date and clock are plain text in `<p>` elements. h1 is `Queue`; the page has exactly one h1.
- Reading order is the DOM order of §3.2. No `aria-label` overrides.
- Contrast ≥ 7 : 1 for name and date. Status words, icons and rows unchanged.

### 3.7 Components and shared files
- **Changed (TV-only):** `apps/web/lib/tv-labels.ts` (`title`, `heading`, new CSS classes `tv-center`, `tv-when`, `tv-date`, narrow rules), `apps/web/app/tv/[center]/tv-board.tsx` (header markup, name state), `clock.tsx` may also render the date or a sibling `TvDate` (builder's choice; `tv-clock` text and test id unchanged), `apps/web/lib/tv-board-logic.ts` (IST date text beside `istTime`; name read in or beside the poller per the architect).
- **No new shared component.** No change to `packages/domain` is needed for the TV (date maths stays in `tv-board-logic.ts`).
- **Overlap with feature 11:** 11 changes TV state words and rows in the same two files (`tv-labels.ts`, `tv-board.tsx`). 09 edits only `TV_COPY.title`, `TV_COPY.heading`, the header block and new CSS classes; 11 should rebase on 09 (or the reverse) with the header untouched by 11.

## 4. UX acceptance criteria
Tests: jest-expo + RNTL for mobile (fake timers, `TZ` set to a non-IST zone, e.g. `America/New_York`, so IST-by-offset is proven); Maestro for the visible copy on Android; Playwright for the TV (mocked `page.route` incl. the new name read, `page.clock`); Vitest for pure formatters; manual items marked.

### 4.1 Copy (mobile and console)
- **UX-AC-1 Combo copy exact.** Given each screen of §1 rows C1–C12 in the state where the string shows, then the new string is present exactly (string equality) and the old string is absent. In particular: wallet hero, Confirm and Order (complete choice) each show a Text whose whole content is exactly `Tea + Shake Combo - 1 Credit` (U+002B, U+002D, single spaces); Order summary lines are exactly `Ginger · Hot` and `Vanilla` (no `—`); Order card shows `1 credit will be used at E2E Center.`; visit status shows `1 credit used at E2E Center.`; refunded cancelled visit shows `1 credit was returned to your balance at E2E Center.`; staff sheet shows `Refund 1 credit to E2E Member` and, in refund mode, `Adds 1 credit back at E2E Center.`; the console dialog's credits help reads `1 credit = 1 Tea + Shake Combo. Up to 100 per subscription.` and stays the field's `aria-describedby` target.
- **UX-AC-2 No "free", no "shake credit".** Given the non-test sources under `apps/mobile/src`, `apps/web/components/console` and `apps/web/app/console`, then no user-visible string literal matches `/\bfree\b/i` in a price sense or `/shake credit/i` (CI grep with an allow-list for code comments and identifiers, e.g. `Object.freeze`, "free text", "free adjustment"); and no Order summary line ends with `— free`.
- **UX-AC-3 Price line read once, plainly.** Given TalkBack on Confirm and on Order (complete choice), when the user swipes to the price line, then it is one element read as `Tea and shake combo, 1 credit` (no "plus", no "dash"). Given the wallet, then the hero is still one element labelled exactly `{n} shakes left at {center}` (unchanged).
- **UX-AC-4 Order heading.** Given the Order screen, then the shake choice group's visible heading is exactly `Shake` and no text contains `uses 1 credit`.

### 4.2 Visit card time and clock (mobile)
- **UX-AC-5 Check-in time on both cards.** Given an active visit with `accepted_at` = `2026-12-21T05:12:30Z` and the device time zone not IST, when the status screen shows the Tea and Shake cards, then each card shows exactly `Checked in 21 Dec, 10:42 am`. Given `accepted_at` = `2026-12-20T18:35:00Z`, then `Checked in 21 Dec, 12:05 am`. Given `2026-12-21T06:30:00Z`, then `Checked in 21 Dec, 12:00 pm`.
- **UX-AC-6 Clock ticks every second, IST.** Given fake timers with the phone clock at `2026-12-21T05:13:07Z`, when the cards show, then each card shows `Now 10:43:07 am`; when 1000 ms pass, then both show `Now 10:43:08 am` (the same text on both cards, from one timer). Given the phone clock at `2026-12-21T18:29:59Z` and 1000 ms passing, then `Now 11:59:59 pm` becomes `Now 12:00:00 am`.
- **UX-AC-7 Clock pauses when not visible.** Given the cards showing, when the screen loses focus or the app goes to the background, then no timer fires (the clock text does not change); when focus or foreground returns after 30 s, then within 1 s the clock shows the current time (30 s later), not the stopped one. When the screen unmounts, then no timer is left pending.
- **UX-AC-8 No clock where there are no cards.** Given loading, first-load error, or no active visit, then no `Now …` text exists and no 1 s timer is pending. (Completed and cancelled: per Q-1; if (a), one time row exactly as UX-AC-5/6 under the ended block; if (b), none.)
- **UX-AC-9 Offline keeps the clock.** Given the cards showing and the device going offline, then the `No connection` banner and greyed pills show as today, both time rows stay, and the clock still advances each second.
- **UX-AC-10 Unparsable check-in time.** Given a visit whose `accepted_at` is not a valid date (defensive fixture), then the cards render as today without a time row and the screen shows no `NaN` or `Invalid`.
- **UX-AC-11 TalkBack: time row is one stable element.** Given the cards showing, then (a) the existing card block's accessibility label is exactly what it is today (e.g. `Tea, Ginger, hot, in queue. Wait for token 0 1 2 at the tea counter.`); (b) the next element in swipe order is the time row with the label exactly `Checked in 21 December, 10:42 am`; (c) the `Now …` text is hidden from accessibility (`importantForAccessibility` `no-hide-descendants` and `accessibilityElementsHidden` true) and no element has an `accessibilityLiveRegion` other than those that exist today; (d) after advancing 5 × 1000 ms no accessibility label on the screen has changed and `AccessibilityInfo.announceForAccessibility` was not called (spy); (e) focus is not moved by a tick.
- **UX-AC-12 Large font, narrow screen (manual + jest structure).** Given a real Android phone at 320 dp width and 200 % font size (and jest: the time row has `flexWrap: 'wrap'`, no `numberOfLines`, no `maxFontSizeMultiplier`), when the status screen shows both cards, then the check-in text and the clock are fully visible (wrapping onto two lines is allowed), nothing is clipped or ellipsised, and there is no horizontal scroll; recorded with a screenshot in release evidence (fixture data only).
- **UX-AC-13 Contrast.** Given the time row, then its text colour is `colors.ink` on `colors.paper` (≥ 4.5 : 1; ≈ 12 : 1), never `muted` on `line`.
- **UX-AC-14 Live vs screenshot (manual, staging).** Given a member check-in on staging, then the card's check-in time equals `accepted_at` in IST (± 1 min) and the seconds visibly change within 1 s (intent metric 2), on a real phone.

### 4.3 TV header
- **UX-AC-15 Title.** Given `/tv/<any valid-format slug>`, then `document.title` is exactly `Queue · Wellness Pass` and never contains the slug or the center name (replaces 06 UX-AC-1's title string).
- **UX-AC-16 Header content and order.** Given a good board read and a name read answering `E2E Center`, then the header shows, in DOM order, the text `Wellness Pass`, an h1 with accessible name exactly `Queue` (the only h1), `tv-center-name` with text exactly `E2E Center`, `tv-date` matching `^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d{1,2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)$`, and `tv-clock` matching `^\d{1,2}:\d{2}$` (06 pattern unchanged); `tv-date`'s bounding box is left of `tv-clock`'s and both are right of `tv-center-name`'s.
- **UX-AC-17 Date value and midnight flip.** Given the server-corrected time at `2026-12-21T05:12:00Z`, then `tv-date` reads `Mon 21 Dec` and `tv-clock` `10:42`. Given `2026-12-21T18:29:59.500Z` and the page clock advancing 1 s, then within 1 s `tv-date` reads `Tue 22 Dec` and `tv-clock` `00:00`. The date follows the server time, not the browser clock (browser clock set 3 h off, as 06 UX-AC-2b).
- **UX-AC-18 Server HTML.** Given the raw HTTP response for `/tv/<slug>` of an active center, then `tv-clock` text is `--:--`, `tv-date` and `tv-center-name` are present and empty, and the body (incl. the RSC payload) does not contain the center's name (06 UX-AC-27 check kept).
- **UX-AC-19 Long name.** Given a name read answering an 80-character name, at 1920×1080 and 1280×720, then: `tv-center-name` textContent equals the full 80 characters; its computed `white-space` is `nowrap`, `overflow` `hidden`, `text-overflow` `ellipsis`; its `scrollWidth > clientWidth` (it is cut); its right edge ≤ `tv-date`'s left edge; `tv-date` and `tv-clock` are fully inside the 5 % safe area; the header height is ≤ 0.07 × `innerHeight` + 1 px; and 06 UX-AC-20 (no scrollbars, rows inside the safe area, worst case 6 rows per column) still passes with this name shown.
- **UX-AC-20 Short name, no cut.** Given the name `E2E Center`, then `tv-center-name` `scrollWidth ≤ clientWidth`.
- **UX-AC-21 No name (unknown or inactive).** Given the name read answering null, then `tv-center-name` is in the DOM with empty text and zero rendered width (no separator rule visible), the rest of the header is as UX-AC-16, and the board behaves exactly as 06 S10. Given (real stack) an unknown valid-format slug and an inactive center, then their `tv-board` inner text is identical after replacing times and the date with placeholders; an active center with an empty queue differs from them only by its name (amends 06 UX-AC-8).
- **UX-AC-22 Name read fails.** Given every name read failing (HTTP 500) and good board reads, then the board reaches `data-state="live"` with rows, `tv-connection` reads `Live · updated …`, `tv-center-name` is empty and no error text appears; when a later name read succeeds, then the name shows within one poll interval + 1 s. Given a name already shown and a later name read failing, then the name stays. Given a name shown and a later successful read answering null, then the name is removed.
- **UX-AC-23 Name in every JS state.** Given a name shown, when the board goes to reconnecting and then stale (06 UX-AC-13/14), then the name, date and clock stay visible while rows are removed; on back online they are unchanged. Given the fallback (no JS, 06 UX-AC-25; or chunks blocked, UX-AC-26), then the header shows `Wellness Pass`, `Queue` and `--:--`, and `tv-center-name` and `tv-date` are empty.
- **UX-AC-24 Name is text, not markup.** Given a name read answering `<b>A&B</b> "Centre"`, then `tv-center-name` textContent is exactly that string and no `b` element exists inside the header.
- **UX-AC-25 Sizes and contrast.** Given a good read at 1920×1080 and 1280×720, then `tv-center-name`, `tv-date` and `tv-clock` computed `font-size` ÷ `innerHeight` ≥ 0.044; their colour is `rgb(246, 246, 239)` on `rgb(23, 59, 50)` (≥ 7 : 1); every 06 UX-AC-18/19 assertion still passes (token size, 6 rows).
- **UX-AC-26 Still nothing focusable, no live region.** Given a good read with a name, then 06 UX-AC-22 passes unchanged (no `aria-live`/`role=status|alert|log` in `tv-board`, Tab leaves focus on `body`, no `a|button|input|[tabindex]`).
- **UX-AC-27 Privacy.** Given a real-stack center with fixture members who have open orders, then the TV DOM contains the center's name **only** as the text of `tv-center-name`, and still no `+91`, 10-digit phone run, UUID or member display name; the visible-text allow-list of 06 UX-AC-21 becomes: §1 copy (with `Queue`), tokens, times, the `tv-date` pattern, and the exact center name (amends 06 UX-AC-21).
- **UX-AC-28 Narrow.** Given a 390×844 viewport and a good read with a 40-character name, then the name is on its own line below `Queue`, one line with an ellipsis, `tv-date` and `tv-clock` are on the next line, and `scrollWidth ≤ clientWidth`.
- **UX-AC-29 Real TV (manual, release gate, repeats 06 UX-AC-30).** Given the board on the pilot TV at 6 rows / 8vh tokens with the Pondicherry (or staging test) center, then the owner records that, from the farthest point of the queue line, a person reads the center name, `Queue`, the date and the time, as well as a 4-digit token and its status word; the name, date and clock are not cut by overscan; evidence in `sdlc/releases/R1.1/`. If the date or name is unreadable while tokens pass, the fallback is a header type change only (not fewer rows), decided with the owner.

## 5. Test ids the tester will need
| ID | Element | Screen | State(s) |
|---|---|---|---|
| `tv-center-name` | `<p>` center name in the TV header | TV | always in the DOM when the board renders; empty when unknown |
| `tv-date` | `<p>` IST date | TV | always in the DOM; empty before the first tick and in fallback |
| `visit-card-time-tea`, `visit-card-time-shake` | the accessible time row in each card | Android visit status | active (and ended per Q-1) |
| `visit-card-clock-tea`, `visit-card-clock-shake` | the `Now …` Text in each row | Android visit status | same |
| `wallet-price-line`, `confirm-price-line`, `order-price-line` | the `Tea + Shake Combo - 1 Credit` Text, one id per screen (architect plan P-9, 22 Dec: a single id on three screens would let a wait pass on the wrong screen) | Android wallet, Confirm, Order | where shown |

`tv-clock` and every 06 id are unchanged. Final ids are the tester's to list in its handoff (10 Dec rule); these are proposals.

## 6. Existing tests that pin changed behaviour (owner approval needed; tester edits, never weakens)
Beyond the copy pins already listed in intent "Constraints" (jest Confirm/Order/CancelSheet/VisitStatus lines, Maestro `checkin.yaml`, `checkin-recovery.yaml`, `checkin-refusals.yaml`, `staff-checkin-member-view.yaml`, `staff-cancel-refund.yaml`, `scripts/tests/maestro-taps.test.sh:113`, `tv-labels.test.ts:40,42`, `tv.spec.ts:4,128`, `test-utils/tv.ts:29,31`), this design also contradicts:
1. `apps/web/e2e/tv-real.spec.ts:170` (UX-AC-21: "no center name" in the TV DOM) → the name is now expected, in `tv-center-name` only (UX-AC-27). Line 211 (raw server HTML has no center name) **stays**.
2. `apps/web/e2e/tv-real.spec.ts:150` (UX-AC-8: active empty board = unknown slug) → differs by the name (UX-AC-21). Line 149 (inactive = unknown) **stays**.
3. `apps/web/e2e/tv-real.spec.ts:173–179` visible-text allow-list → add the date pattern and the exact center name.
4. `apps/web/e2e/tv-real.spec.ts:124` "no other Supabase URL" → allow the new name read (architect names it).
5. Mocked TV specs (`tv-board.spec.ts`, `test-utils/tv.ts` routing) must route the new name read, or it reaches the network.
6. Maestro card labels (`checkin.yaml:133–139`, `checkin-recovery.yaml:158–161`) **stay unchanged** by design (§2.6), so they need no edit.

## 7. Owner questions
- **Q-1 Ended visits: show the time row?** After the shake is served ("Enjoy your shake!") or the visit is cancelled, the Tea and Shake cards are not shown, so today there would be no time on screen — and a screenshot of "Enjoy your shake!" is the one most likely to be reused. (a) Show one time row (`Checked in …` + `Now …`) under the ended block. (b) Cards only, as written in the intent. **Recommend (a):** same component, one more state, no new copy; covers the screenshot case the owner described.
- **Q-2 "Shakes left" and the ledger label "Shake".** The balance reads `10 shakes left` (`SHAKES LEFT AT …`, `Shakes left after: 9`) and each debit row in history is labelled `Shake … 1 credit removed`. Both count combos (one shake per combo) but still name the shake. (a) Keep both in 09. (b) Rename now (e.g. `10 combos left`, history label `Combo`): `packages/domain` `ledgerCopy` change + ≈ 80 pinned jest/Maestro/console lines. **Recommend (a):** each combo has exactly one shake, so the count stays true and is what members already learned; the "free" message is gone everywhere; revisit after the pilot if members are confused.
- **Q-3 Clock wording.** (a) `Now 10:43:07 am` (labelled, so staff do not read it as the check-in or update time). (b) bare `10:43:07 am` beside the check-in time. **Recommend (a).**
- **Q-4 Confirm screen line.** (a) Only `Tea + Shake Combo - 1 Credit` (center already in header and balance line). (b) Keep the center: add a second line `1 credit will be used at {center}.` as on Order. **Recommend (a):** shorter at the counter; Order repeats the center before anything is spent.
