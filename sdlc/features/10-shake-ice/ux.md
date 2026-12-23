# UX: 10 shake ice ("With ice" / "Without ice")
Status: **approved** with the 10 spec (owner 22 Dec 2026 18:26 IST; designer Q-1..Q-4 (a)) — was draft (designer, 22 Dec 2026) · Feature: 10-shake-ice · Release: R1.1
Inputs: approved intent (owner 22 Dec 12:19 IST, Q-1..Q-8 as recommended: kind `shake_ice` "Shake ice"; own `ice_*` order columns; choice shown and required only while the centre has ≥ 1 active ice item; `shake_ice` exempt from `last_active_item`; no backfill; missing `iceId` = null), `sdlc/product/references/ui-reference.md`, 04 UX §5 (Order), 07-B UX §B2–§B5 (guest sheet, staff card), 08-B UX (Drinks menu), 09 `ux.md` (combo copy, visit-card time row), current code on `feat/10-shake-ice` with 09 merged (`OrderScreen.tsx` already shows `Tea + Shake Combo - 1 Credit`).
This file is the UX section of the 10 spec. The architect copies or links it into `spec.md`; API names, codes and columns are the architect's (names used here, `ice_label`, `iceId`, `shake.iceLabel`, are placeholders until the spec fixes them).

## 0. Rules for this feature
1. **Ice behaves exactly like tea temperature**, reusing the existing `ChoiceGroup` (`layout="row"`), `ChoiceTile`, `ErrorLine` and the 04 preselect/focus rules. **No new shared component.**
2. **Offered = at least one active `shake_ice` item at the centre.** Offered → the group is shown and a choice is required. Not offered → no group, no error, no ice text anywhere, and every screen looks exactly as it does today (byte-identical strings), so fixture centres without ice and existing tests are unaffected.
3. **Labels come from the menu, as stored.** No built-in "With ice"/"Without ice" text in the apps; the centre names its items. After placement the order's snapshot label is shown (D-46), never the current menu label.
4. **Ice is a shake detail, never a price.** It does not change the price line (`Tea + Shake Combo - 1 Credit`, 09) or the credit lines.
5. **Feature 11 redesigns staff cards.** 10 changes only the text of the existing drinks line on the staff cards: no new element, row, icon, style or testID there.
6. **Nothing on the TV, console Queue monitor or daily counts** (intent; D-60 principle 5).
7. **Ice text is never colour-coded or iconised** (no blue for ice, no snowflake glyph): plain ink text, read by TalkBack as words.

## 1. Member Order screen (`OrderScreen.tsx`)
### 1.1 Purpose and entry
The member says how they want the shake while ordering, so staff no longer ask at the counter. Entry unchanged: Confirm center → Continue (scan or `wellnesspass://checkin/<slug>`, D-51).

### 1.2 Layout (centre offers ice)
Top to bottom (new group in **bold**):
```
Back
YOUR ORDER AT {CENTER}
Choose your tea and shake                       h1
Tea flavor          [Ginger] [Mint] [Surprise me]
Tea temperature     [Hot] [Warm]                    row
Shake               [Vanilla] [Chocolate]
**Shake ice         [With ice] [Without ice]**      row  ← new, directly under Shake
┌ summary card ─────────────────────────────┐
│ Ginger · Hot                               │  order-summary-tea (unchanged)
│ Vanilla · With ice                         │  order-summary-shake: {shake} · {ice}
│ Tea + Shake Combo - 1 Credit               │  price line (unchanged)
│ ─────────────                              │
│ 1 credit will be used at {center}.         │
│ Shakes left after: {n}                     │
└────────────────────────────────────────────┘
[ Place order ]
Cancel
```
- **Group:** `ChoiceGroup` with `label="Shake ice"` (visible heading and radiogroup name), `layout="row"`, options = active `shake_ice` items in menu order, label as stored, no sub-text, no "Surprise me".
- **Placement:** immediately after the Shake group (it qualifies the shake, as temperature follows tea flavour).
- **Centre does not offer ice:** the group is not rendered at all (no heading, no empty card, no "not available" line); the shake summary line stays `{shake}`; everything else unchanged.
- **Narrow / large font:** inherited from `ChoiceGroup`: below 360 dp width or above font scale 1.3 the row becomes one full-width tile per line. At 320 dp / 200 % font every label wraps, never truncates (no `numberOfLines`); tiles stay ≥ 48 dp high.

### 1.3 Choosing, required and preselect
| Situation | Behaviour |
|---|---|
| Exactly 1 active ice item when the screen opens | Preselected (✓, mint, green border), same rule as temperature: only at open, never after a menu re-read. The group is still shown so the member sees what they get. |
| ≥ 2 active ice items | None selected; the member must pick one. |
| Member taps a tile | It becomes selected; the ice error (if shown) clears. |
| A chosen item disappears after a menu re-read | The choice drops out (existing `pickIn` rule); the group shows nothing selected. |
| Re-read shows 0 ice items | Group disappears; ice is no longer required; the summary shows `{shake}`. |
| Re-read shows ice items where there were none | Group appears with nothing selected (no preselect after a re-read), required from then on. |

**Summary card while incomplete** (muted line, one at a time, first that applies):
1. tea or shake missing → `Choose a tea and a shake to see the total.` (unchanged)
2. temperature missing → `Choose a tea temperature to see the total.` (unchanged)
3. ice offered and missing → `Choose ice for your shake to see the total.` (new)

**Place order with ice missing:** the group shows `! Choose ice for your shake.` under it (danger, `ErrorLine`, not a live region) and focus moves to the ice radiogroup (its hint carries the error, as `ChoiceGroup` does today). Focus order for several missing groups = visual order: tea → temperature → shake → ice. Nothing is sent.

### 1.4 Submitting, errors, offline
- Submitting, no answer (Try again / Change order), offline banner, disabled look: unchanged. The ice tiles lock with the other tiles while busy or in the no-answer alert (ui-reference "Disabled" for tiles).
- **Ice item no longer available / ice now required** (centre deactivated the item or added ice between open and submit): the server's refusal is shown with the existing inline copy `That choice isn't available now. Choose another.` (the `menu_item_unavailable` copy from `errorCopy`), focus to the alert, and the menu re-reads (existing path). After the re-read the ice group shows per §1.3. **Architect:** please answer a missing-but-required or inactive/wrong-centre `iceId` with `menu_item_unavailable` (or another code that the app already maps to this copy), so old bundles (Q-6) also get "Choose another" plus a re-read instead of the generic error. If the spec chooses a new code, add it to `inlineCopy` with the same text.
- **Blocked states** (paused, no credits, not a member, centre inactive/not found): unchanged; ice plays no part.
- **Menu not set up** (no tea flavour, temperature or shake): unchanged dashed card; ice is not part of "set up".

### 1.5 Accessibility
- Radiogroup name "Shake ice"; each tile is a radio with the item label; selected state from `accessibilityState.checked` (existing `ChoiceTile`).
- TalkBack reading order: … Shake group → Shake ice group → summary (`Ginger · Hot`, `Vanilla · With ice`, `Tea and shake combo, 1 credit`, …) → Place order.
- Contrast and targets inherited from `ChoiceTile` (ink on paper/mint ≥ 7:1; tiles ≥ 48 dp).

## 2. Staff "Add a guest" sheet (`GuestVisitSheet.tsx`)
Same rules as §1, applied to the sheet's own menu read (`fetchMenu(centerId)`, one read on open):
- **Group:** `ChoiceGroup label="Shake ice" layout="row"` directly under the Shake group, only when the centre has ≥ 1 active ice item. One item → preselected when the menu first loads (the sheet's `preselected` ref rule), never after a re-read.
- **Summary card (complete):** `{tea} · {temperature} — tea` (unchanged) and `{shake} · {ice} — shake` (e.g. `Vanilla · With ice — shake`); without ice offered `{shake} — shake` (unchanged). `Guest pays in cash at the counter.` unchanged.
- **Incomplete summary** (first that applies): `Choose a tea and a shake to see the order.` · `Choose a tea temperature to see the order.` (both unchanged) · `Choose ice for the shake to see the order.` (new).
- **Add guest visit with ice missing:** `! Choose ice for the shake.` under the group, focus to the ice group (order tea → temperature → shake → ice). Nothing sent.
- **Refusal for an unavailable/required ice item:** existing `That choice isn't available now. Choose another.` + menu re-read (same request to the architect as §1.4). `invalid_order` with ice missing focuses the ice group when it is the first incomplete group.
- **No answer / unreadable / Change drinks:** unchanged; "Change drinks" unlocks the ice tiles with the others.
- **Result view:** the order line under the token adds the ice label after the shake, from the server's 200 only: `Ginger · Hot · Vanilla · With ice` (no ice → unchanged). If the 200 has no ice label, nothing is added.
- **Loading / failed menu / offline at open / menu not set up:** unchanged.
- 320 dp / 200 % font: the sheet scrolls; the new group wraps to full-width tiles like the others.

## 3. Staff queue cards (minimal; feature 11 redesigns them)
- **Shake card** (`QueueOrderCard`, kind shake) — drinks line text only:
  - shown: `{shake_label} · {ice_label}` e.g. `Vanilla · With ice`; `ice_label` null → `{shake_label}` (unchanged).
  - spoken (card summary label): the shake part becomes `{shake_label}, {ice_label lower-cased}` e.g. `Token 0 1 2, Asha, Vanilla, with ice, in queue, waiting 3 minutes.` (lower-casing follows the tea temperature pattern). Null → unchanged.
- **Waiting-for-tea card** (`WaitingForTeaCard`, the locked shake on the shake counter): same text change to its drinks line and summary, so the shake counter can prepare ahead.
- **Tea card:** unchanged (ice is not shown on tea).
- **Cancel / refund sheet consequence line** (`CancelSheet`): unchanged (see Q-3).
- Applies to member and guest visits alike (the guest's ice choice is on its shake order).
- No new element, style, icon or testID; the line wraps at 200 % font as today.

## 4. Member visit status (`VisitStatusScreen.tsx`)
- **Shake card item line:** `{shake_label} · {ice_label}` e.g. `Vanilla · With ice`; null → `{shake_label}` (unchanged).
- **Card accessibility label:** `Shake, Vanilla, with ice, {state}.` (ice lower-cased, comma-separated, as the tea card does with temperature); null → unchanged.
- Tea card, token block, 09 time row (`Checked in …` / `Now …`), Done with tea, credit line: unchanged.
- The wallet's active-visit row does not show drinks today and does not change.

## 5. Console Drinks menu (`/console/menu`, `MenuEditor`)
### 5.1 Layout
A **fourth section** after Shakes, same card, controls, dialogs, alerts and audit link as the other three (08-B UX); sections follow `MENU_ITEM_KINDS` order: Tea flavors, Tea temperatures, Shakes, **Shake ice**.
- Heading `Shake ice`; help: `Optional. While at least one is active, members and staff choose one with every shake; with one active option it is chosen for them. With none active, nobody is asked about ice.`
- Add button `Add ice option`; dialog title `Add ice option`; full-list copy uses plural `ice options`.
- Active list `<ol aria-label="Active ice options, in the order members see them">`; Move up/down, Rename, Deactivate as for the other kinds.
- **No last-active rule for ice:** Deactivate is never aria-disabled because an item is the only active one, and the line `At least one … must stay active…` is never shown in this section.
- Inactive list heading `Inactive ice options` (shared sub-line unchanged).

### 5.2 Empty states (dashed card, `data-testid="menu-empty-shake_ice"`)
- No ice items at all: `No ice options — members won't be asked.`
- Only inactive ice items: `No active ice options — members won't be asked. Reactivate one to ask them again.`
Neither is a warning (no "!" and no lime).

### 5.3 Missing-kinds notice
The lime `Members can't check in…` notice never lists Shake ice (ice is optional): a centre with no ice items but the three required kinds shows no notice.

### 5.4 Deactivate dialog, last active ice option
Unchanged title and body; when the item is the **only** active ice option, a second paragraph follows the body: `It is the last active ice option, so members and staff won't be asked about ice.` The toast stays `{label} deactivated. Members can no longer choose it.`

### 5.5 Audit view
Menu rows for this kind show the kind word `Shake ice` in Details (web `audit-copy.ts` map). Nothing else changes.

### 5.6 States
Loading, error, offline, no-permission (staff/member → existing redirect), inactive centre, one-write-in-flight, 768 px / < 768 px stacked rows: all inherited from 08-B, unchanged.

## 6. Copy table (exact; `{…}` = data)
| # | Where | Text |
|---|---|---|
| I1 | Order + guest sheet, group heading and radiogroup name | `Shake ice` |
| I2 | Order, summary shake line (ice offered) | `{shake} · {ice}` |
| I3 | Order, incomplete summary | `Choose ice for your shake to see the total.` |
| I4 | Order, group error | `Choose ice for your shake.` |
| I5 | Guest sheet, summary shake line (ice offered) | `{shake} · {ice} — shake` |
| I6 | Guest sheet, incomplete summary | `Choose ice for the shake to see the order.` |
| I7 | Guest sheet, group error | `Choose ice for the shake.` |
| I8 | Guest result order line | `{tea}[ (surprise)] · {temperature} · {shake} · {ice}` |
| I9 | Staff shake + waiting-for-tea card, drinks line | `{shake} · {ice}` |
| I10 | Staff cards, spoken shake part | `{shake}, {ice lower-cased}` |
| I11 | Member shake card item line | `{shake} · {ice}` |
| I12 | Member shake card spoken | `Shake, {shake}, {ice lower-cased}, {state}.` (+ existing helper / last-updated) |
| I13 | Console section heading; audit kind word | `Shake ice` |
| I14 | Console help | `Optional. While at least one is active, members and staff choose one with every shake; with one active option it is chosen for them. With none active, nobody is asked about ice.` |
| I15 | Console kind words (`MENU_KIND_WORDS.shake_ice`) | heading `Shake ice`, singular `ice option`, plural `ice options` |
| I16 | Console empty, none | `No ice options — members won't be asked.` |
| I17 | Console empty, inactive only | `No active ice options — members won't be asked. Reactivate one to ask them again.` |
| I18 | Deactivate dialog, last active ice option, extra paragraph | `It is the last active ice option, so members and staff won't be asked about ice.` |
| I19 | Console duplicate name (`name_taken`, active item), `shake_ice` | `There is already an ice option called {name}.` (owner default (standing instruction 22 Dec 23:09); other kinds keep "a") |
`·` = U+00B7 with one space each side; `—` = U+2014 with one space each side (as the existing strings). Unchanged strings reused: `That choice isn't available now. Choose another.`, all 08-B dialog/alert copy with the I15 words.

## 7. UX acceptance criteria
Centre fixtures: **Ice-2** = test centre with 2 active ice items `With ice`, `Without ice`; **Ice-1** = one active `Without ice`; **No-ice** = no active ice item (the existing fixture centres).

**Order screen**
- UX-AC-1 Given Ice-2, when the Order screen opens, then a group headed `Shake ice` with tiles `With ice` and `Without ice` (menu order) appears directly under the Shake group, nothing selected.
- UX-AC-2 Given Ice-1, when Order opens, then the `Shake ice` group shows `Without ice` selected.
- UX-AC-3 Given No-ice, when Order opens, then no `Shake ice` text is on the screen and, after choosing tea, temperature and shake, the summary shake line is exactly `Vanilla` and the order sends `iceId: null` (spec AC-21).
- UX-AC-4 Given Ice-2 with tea, temperature and shake chosen but no ice, then the summary shows `Choose ice for your shake to see the total.` and no price line.
- UX-AC-5 Given UX-AC-4, when the member taps Place order, then `Choose ice for your shake.` appears under the ice group with a "!" prefix, no request is sent, and TalkBack focus lands on the `Shake ice` radiogroup.
- UX-AC-6 Given Ice-2 with nothing chosen, when Place order is tapped, then focus goes to the tea group (visual order), and each missing group shows its error.
- UX-AC-7 Given Ice-2 and all chosen (`Vanilla`, `With ice`), then `order-summary-shake` reads exactly `Vanilla · With ice` and the price line is still exactly `Tea + Shake Combo - 1 Credit`.
- UX-AC-8 Given the order was placed with ice and the server refuses it as unavailable, then `That choice isn't available now. Choose another.` shows, focus moves to it, the menu re-reads, and if the chosen ice item is gone the group shows nothing selected.
- UX-AC-9 Given a re-read that removes every ice item, then the `Shake ice` group disappears and Place order succeeds without an ice choice.
- UX-AC-10 Given submitting or the no-answer alert, then the ice tiles are locked with the line-fill look (ink label) and taps do nothing.

**Guest sheet**
- UX-AC-11 Given staff open Add a guest at Ice-2, then a `Shake ice` group appears under Shake; at Ice-1 it is preselected; at No-ice it is absent and the sheet is unchanged.
- UX-AC-12 Given Ice-2 and no ice chosen, when Add guest visit is tapped, then `Choose ice for the shake.` shows, focus moves to the ice group, nothing is sent.
- UX-AC-13 Given a complete guest order with `With ice`, then the summary reads `Vanilla · With ice — shake`, and after the 200 the result order line ends with `· Vanilla · With ice`.

**Staff cards and member visit card**
- UX-AC-14 Given a shake order with ice label `With ice`, then the staff shake card drinks line reads exactly `Vanilla · With ice` and its accessibility label contains `Vanilla, with ice`; the same on the waiting-for-tea card.
- UX-AC-15 Given a shake order with no ice, then the staff shake card and waiting-for-tea card text and labels are byte-identical to today.
- UX-AC-16 Given the member's visit with `With ice`, then the Shake card shows `Vanilla · With ice` and TalkBack reads `Shake, Vanilla, with ice, …`; the Tea card is unchanged.
- UX-AC-17 Given an admin renames `With ice` to `Lots of ice` after the order was placed, when the staff card and member card re-read, then both still show `With ice` (snapshot).

**Console**
- UX-AC-18 Given an admin opens `/console/menu`, then four section headings appear in order: Tea flavors, Tea temperatures, Shakes, Shake ice, with the I14 help text.
- UX-AC-19 Given a centre with no ice items, then the Shake ice section shows exactly `No ice options — members won't be asked.` and no lime missing-kinds notice appears (when the other three kinds have active items).
- UX-AC-20 Given one active ice option, then its Deactivate button is enabled (no aria-disabled) and no "must stay active" line is shown; when opened, the dialog shows the I18 paragraph; after confirming, the section shows I17.
- UX-AC-21 Given Add ice option, when `With ice` is added, then the toast and focus follow 08-B and the audit view lists the row with kind `Shake ice`.

**Accessibility (all screens)**
- UX-AC-22 Given TalkBack on the Order screen at Ice-2, when swiping forward from the Shake group, then the next stops are the `Shake ice` radiogroup and its tiles (`With ice, radio button, not checked` …), then the summary card, then Place order.
- UX-AC-23 Given a 320 dp wide phone at 200 % font, when Order or the guest sheet shows the ice group, then each ice tile is full width, its label wraps without truncation, each tile is ≥ 48 dp high, and the page scrolls to Place order / Add guest visit.
- UX-AC-24 Given 200 % font on the staff shake card and member Shake card, then `{shake} · {ice}` wraps onto further lines without truncation and the card's actions stay ≥ 56 dp (staff) / 48 dp (member).
- UX-AC-25 Given the console at keyboard only, when tabbing through the Shake ice section, then every control is reachable in visual order with a visible focus ring, each 48 px tall, and ice-only states (I16, I17, I18) are read as text (no colour-only signal).
- UX-AC-26 Given any ice label on any screen, then it is ink on paper/cream/mint (≥ 7:1), never coloured or replaced by an icon.

## 8. Notes for tester / architect
- Testability IDs (tester decides): suggested `order-ice-group` / `guest-ice-group` on the two radiogroups; existing `order-summary-shake` and card testIDs carry the new text. Staff cards get no new testID (rule 0.5).
- Maestro: if the shared E2E centre gets ice items, existing flows that assert `Vanilla` alone on staff/member cards would change; prefer a separate ice centre or flow (intent Q-5) — tester/architect to confirm.
- Feature 11 overlap: only the drinks-line string builders in `QueueOrderCard` and `WaitingForTeaCard`; 11 keeps I9/I10.
