# UX: 11 Queue workflow — Ready, Collect!!, Post-serve, token pick-up
Author: designer · Status: **draft** (for the 11 spec gate; merged into spec.md "UX flows & screens" by the orchestrator) · Date: 2026-12-21
Inputs: intent (approved 21 Dec 18:45 IST: owner decisions 1–7, O-1..O-8 (a), P-1..P-5, owner clarification on Post-serve), architecture.md (D-04, D-29, D-46, D-51, D-53, D-55, D-56, D-57, D-60, D-65), `ui-reference.md`, 05 spec UX §0–§13 (staff queue, beat, cancel sheet, connection states), 06 TV UX (as built in `apps/web/lib/tv-labels.ts`, `tv-board-logic.ts`), 07-B guest flows (`GuestTag`, guest hint), 08-A ux (console monitor, daily counts), current code (`QueueScreen.tsx`, `QueueOrderCard.tsx`, `WaitingForTeaCard.tsx`, `CounterTabBar.tsx`, `QueueMoreSheet.tsx`, `VisitStatusScreen.tsx`, `orderLabels.ts`, `queue.ts`), owner R1.1 feedback item 3 + reply 4 (check-in date/time and live clock on cards; 09 does the member card, 11 the staff card).
Example data: fixture names only ("E2E Member", staff "E2E Staff A", "E2E Staff B"); never real names or phones. "E2E Staff A/B" here mean two staff at the same centre: in jest-expo any double names; in Maestro A is the signed-in fixture staff (`…00002`) and the colleague B is a pool staff member at E2E Center ("E2E Tmp Maestro Staff n") driven through `scripts/queue.js` (spec Test strategy §5, C-1).

Scope tags: **[B]** = 11-B (Android staff + member, TV, console). 11-A has no new screens; it carries a small compatibility change set whose exact strings are fixed in spec.md → API → "11-A compatibility strings" (C-3: final wording from this file for anything new, every existing string unchanged until 11-B). It must deliver the read fields and refusal codes listed in §10.

---

## 0. Cross-cutting rules (11 additions to 05 §0)

1. **Words.** "New" = a waiting token nobody has picked up (`queued`, unowned). "Your token" = the one token you picked up and have not served. "Ready, Collect!!" = owner text, verbatim (capital C, two "!"), used on the TV and the member screen; staff see the shorter pill "Ready". "Served" = handed over at the counter (from 11; before 11 it meant "made"). "Post-serve" = teas handed over whose member has not tapped Done with tea. "Take over" = move another person's token to you. "Tea done" stays the staff action that ends the tea and unlocks the shake.
2. **Staff state labels** (`staffOrderStateLabel(kind, state)` changes; text + glyph, glyph hidden from TalkBack; pills ink on mint):

   | Kind · state | Staff pill | Glyph | Primary (owner only) | Busy | Beat |
   |---|---|---|---|---|---|
   | tea/shake `queued` | New | ○ | Start preparing (FIFO-first only, §2c) | Starting… | ✓ Preparing |
   | tea/shake `preparing` | Preparing | ◐ | Mark ready | Marking ready… | ✓ Ready |
   | tea/shake `ready` | Ready | ● | Mark served | Marking served… | ✓ Served |
   | tea `served` (Post-serve tab) | Served, drinking | ✓ | Tea done | Saving… | ✓ Tea done |
   | shake `locked` | (not shown on staff lists in 11) | — | — | — | — |
   | shake `served`, tea `completed`, `cancelled`, unknown | (card leaves) | — | — | — | — |

   Changes from 05: pill "In queue" → **"New"**; new `ready` row; tea `served` leaves the Tea tab for Post-serve. The "Served, drinking" glyph changes from "●" to "✓" so "●" means Ready everywhere (staff, member, TV, console).
3. **One tap per forward state change** (05 §0 3), unchanged: Start, Ready, Served and Tea done are each 1 tap on the card's primary; no confirm dialog. Take over is 2 taps (button + confirm, owner O-2 (a)).
4. **Beat, vibration, idempotency, no-answer retry, per-card lock** (05 §0 4–6): unchanged and apply to every new action (Mark ready, Take over). A card never moves under the finger during its 800 ms beat.
5. **Arming rule (new, double-tap safety under FIFO).** Only one New card shows an enabled "Start preparing". When that card leaves (this phone's Start, another phone's Start, a `state_changed` collapse, a cancel), the next New card's "Start preparing" is shown **disabled ("line" fill) for 800 ms after it moves into first place**, then enabled. A second tap aimed at the old first card therefore can never start the next token. No announcement; the delay is visual only.
6. **Ownership is shown in words, never colour alone.** Your own token carries the line "You started this" (spoken "started by you"); another person's carries "With {name}" (spoken "with {name}"). No colour coding of owners.
7. **Live updates** (05 §0 7, D-57): unchanged. One `staff_queue` read feeds all three tabs and both filters; a tab or filter switch never reads. Polling at `staff_poll_interval_ms`; one read after each definite answer.
8. **Time on cards (owner item 3 / reply 4).** Every staff card shows the visit's check-in time in center-local time (`tea_queued_at`, which is the check-in instant for members and the creation instant for guests): "Checked in 10:42 am". The Queue header shows a **live clock** with the date (§2a 2). The existing "Waiting n min" stays and keeps its 15 s refresh. Date on the card is omitted on purpose: the queue holds only today's service day (D-54), and the header clock carries the date (owner question Q-3).
9. **Large font / small width** (05 §0 8): 360 × 640 design, works at 320 dp and 200 % font. New controls wrap and grow; none truncate. The tab bar keeps `maxFontSizeMultiplier` 1.3 and grows in height.
10. **Accessibility mechanics** (05 §0 9): unchanged — focus or announce, never both; refusals after this phone's tap move focus to the card line; background changes (new orders, takeovers, other phones' moves) are announced politely and never move focus. Targets: queue primaries ≥ 56 dp; Take over, filter segments, tabs, "⋯", header buttons ≥ 48 dp (tabs ≥ 64 dp).
11. **Route params (D-51):** no new route. Filter and tab are screen memory only (every launch: Tea tab, My queue). No param selects a filter, tab or token.

---

## 1. Android staff: center chooser — unchanged (05 §1)

## 2. Android staff: Queue (changed) — [B]

### 2. Purpose and entry
Purpose: let each staff member see the next token to make, pick it up with one tap, take it through Ready and Served, and see colleagues' tokens when a phone is stuck. Entry unchanged (05 §1: staff mode start, Change center, back from Not served).

### 2a. Layout (top to bottom = TalkBack order)
1. Offline banner (unchanged).
2. **Header** (paper): eyebrow line **"COUNTER · {Mon 21 Dec} · {10:47 am}"** (live clock, center-local time from the device clock, updates on the minute; not a live region; TalkBack reads "Counter, Monday 21 December, 10:47 am") · center name (header) · "Add guest" · "Change" (> 1 center) · "More". At 320 dp / 200 % the eyebrow wraps under itself; buttons wrap to a second row (as built).
3. Status line (unchanged, `ConnectionStatusLine`).
4. Notice slot and toast slot (unchanged). The notice slot also carries the "taken over" and "no longer in the queue" notices (§2h).
5. **Filter** (new, Tea and Shake tabs only; hidden on Post-serve): one segmented control, two segments **"My queue"** and **"All"**, each ≥ 48 dp, full width together, `accessibilityRole="radiogroup"` labelled "Show", segments `radio` with `checked`. Selected: green fill, paper text, bold; unselected: paper fill, green border, ink text (selected differs by fill + bold + checked state, never colour alone). The filter is **one choice shared by Tea and Shake** (switching tabs keeps it); default **My queue** on every launch.
6. Tab content heading (h2): "Tea queue" / "Shake queue" / "Post-serve", count in its label (see §2b).
7. List (scroll, pull-to-refresh "Refresh queue"); sections per §2c–§2e.
8. **Counter tab bar** (fixed bottom): **three tabs**: "Tea · {n}", "Shake · {n}", "Post-serve · {n}" (§2b).

### 2b. Tabs and counts
| Tab | Badge `n` (cards in that tab under the current filter) | Tab label (spoken) |
|---|---|---|
| Tea | My queue: New teas + your tea (0–1). All: New + every Preparing/Ready tea | "Tea counter, {n} tokens" (n = 1: "Tea counter, 1 token") |
| Shake | same rule for shakes | "Shake counter, {n} tokens" (n = 1: "Shake counter, 1 token") |
| Post-serve | served teas with a locked shake (no filter; unowned) | "Post-serve, {n} teas waiting for Tea done" (n = 1: "Post-serve, 1 tea waiting for Tea done") |

- Before the first good read: "Tea" / "Shake" / "Post-serve", no counts (05 ruling B4b kept).
- "orders" becomes "tokens" in tab and heading labels (staff now think in tokens they pick up).
- The 05 "Waiting for tea" section is **removed** from the Shake tab: a served tea now lives in Post-serve; a tea not yet served is visible on the Tea tab. The Shake label no longer speaks a waiting-for-tea count.
- Width: each tab one third. At 320 dp / 200 % font the labels wrap to two lines ("Post-serve" / "· 4") and the bar grows; never truncated.

### 2c. Tea and Shake tabs — **My queue** (default)
Sections in this order (each section heading h3, hidden when empty):

1. **"Your token"** (0 or 1 card on this tab): your Preparing or Ready order of this kind.
2. **Elsewhere line** (only when your open token is on the *other* tab or at another center): one row card, paper, line border: "Your token: Shake 012 · Ready" + text button **"Go to Shake"** (≥ 48 dp; 1 tap switches tab; label "Go to your shake token 0 1 2"). For a token at another center (P-2, known only from a refusal, §2i): "You have an open token at {center}." with no button.
3. **"New · {n}"**: every New token of this kind, strict FIFO (`queued_at`, then token), oldest first.

**Order card (mine)** — `QueueOrderCard`, 05 layout kept:
| Part | Detail |
|---|---|
| Row 1 | Token (36 sp) · pill (§0 2) · "⋯" top right |
| Row 2 | Member name, or Guest tag (07-B) |
| Row 3 | Drinks: tea "Ginger · Warm" (surprise as 05); shake label (+ 10's ice choice when 10 lands, e.g. "Vanilla · With ice") |
| Row 4 (muted 14) | "Checked in 10:42 am · You started this" |
| Row 5 (muted 14) | Preparing: "Preparing 3 min" · Ready: "Ready 2 min" (time in the current state from `*_state_changed_at`; "under 1 min" below 1) |
| Primary | Preparing → **"Mark ready"**; Ready → **"Mark served"** (≥ 56 dp, bottom, green) |
| a11y summary | "Token 0 1 2, E2E Member, Ginger, warm, preparing, started by you, checked in 10:42 am, preparing 3 minutes." |

**New card, first in line** (oldest New):
| Situation | Primary | Under the primary (muted 14) |
|---|---|---|
| You hold no open token | **"Start preparing"** (enabled after the arming delay, §0 5) | — |
| You hold an open token (any kind, this center) | disabled ("line" fill, ink): **"Finish token {mine} first"** | "You can start the next token after you mark token {mine} served." |
| Offline | disabled "Start preparing" | "Connect to the internet to update orders." |

Row 4/5 on a New card: "Checked in 10:42 am" · "Waiting 4 min".

**New card, not first in line:** no primary button. Muted line **"In line. Start the oldest token first."** (the strict-FIFO rule made visible; spoken as part of the summary: "…, new, in line, checked in 10:44 am, waiting 2 minutes."). "⋯" stays (cancel is allowed on any token, O-4 (a)).

**After Start preparing is confirmed:** beat "✓ Preparing" on the same card, which then re-renders as "Your token" (it is at the top of both sections, so it does not move); the next New card becomes first and arms (§0 5).

**After Mark served is confirmed:** beat "✓ Served", then the card collapses (tea goes to Post-serve unless the member taps Done with tea first; a shake ends the visit). The New first card's button becomes "Start preparing" (arming applies). Focus per 05 §0 9 (next card summary, else the heading).

### 2d. Tea and Shake tabs — **All**
Purpose: see every open token and rescue a token whose phone is stuck.
Sections:
1. **"Being made · {n}"**: every Preparing and Ready token of this kind, any owner (you included), ordered by start time (`tea_preparing_at` / `shake_preparing_at`, unchanged by a takeover; C-2), oldest first.
2. **"New · {n}"**: as My queue (same first-in-line rules and buttons).

**Your card** in All: identical to My queue (primary Mark ready / Mark served).
**A colleague's card** (read-only for its state):
| Part | Detail |
|---|---|
| Rows 1–3 | as above; pill shows their state (Preparing / Ready) |
| Row 4 (muted) | "Checked in 10:42 am · With E2E Staff B" (owner name from the 11-A read; null/unknown → "With another staff member") |
| Row 5 (muted) | "Preparing 6 min" / "Ready 9 min" (so a forgotten Ready row is visible, intent O-1 mitigation) |
| Button | **"Take over"** secondary (outline green, paper fill, green text, ≥ 48 dp, full width, at the bottom). No Ready/Served button on a colleague's card. |
| Take over unavailable | You hold an open token: button disabled ("line" fill) "Take over" + muted line "Finish token {mine} first." · offline: disabled + "Connect to the internet to update orders." |
| a11y summary | "Token 0 1 5, E2E Member, Vanilla, ready, with E2E Staff B, checked in 10:31 am, ready 9 minutes." Button label "Take over token 0 1 5 from E2E Staff B". |

### 2e. Take over sheet (shared `BottomSheet`)
| | |
|---|---|
| Entry | "Take over" on a colleague's card (tap 1). |
| Layout (TalkBack order) | Title (h2) **"Take over token {token} from {name}?"** · Close (header row) · line "{member or Guest} · {drinks} · {state}" · consequence **"{name}'s phone will stop showing it. You will finish it: {next action}."** where next action = "mark it ready" (Preparing) or "mark it served" (Ready) · primary (green, 56 dp) **"Take over"** (tap 2) · secondary **"Keep with {name}"**. No reason field (owner O-2 (a)). |
| Busy | "Taking over…", inputs disabled, one request, key frozen (D-48). |
| Success | Sheet closes; the card stays in place in "Being made" and shows **"You took this over"** in row 4 and your primary (Mark ready / Mark served); beat "✓ Yours" on the primary for 800 ms; one vibration; toast **"Token {token} is yours now."**; focus to the card's primary. |
| Refusals (error line above the primary in the sheet, focus-only) | you already hold a token → "Finish token {mine} first. Nothing was changed." · token moved on (served, cancelled, day closed) → "Token {token} has already moved on. Nothing was changed." · someone else took it first → "Token {token} was already taken over by {name}. Nothing was changed." (name from the re-read; else "by another staff member") · no answer → "! We couldn't confirm this change. Try again to check." + Try again (same key) · access/center/session codes → 05 §2g. After every definite refusal: one re-read; "Keep with {name}" closes. After no answer, "Keep with {name}" and Close stay enabled; closing drops the retry key and the screen re-reads at once (B9 ruling, §13). |

### 2f. Post-serve tab (new; replaces 05 "Waiting for tea")
Purpose: let staff end a tea that was handed over when the member cannot tap Done with tea (owner clarification; expected ~10 % of visits; every guest).
| | |
|---|---|
| Content | Every visit with tea `served` and shake `locked` at this center today; **unowned**; no filter; strict order by `served_at`, oldest first. Not part of any preparation list. |
| Card (`PostServeCard`, replaces `WaitingForTeaCard`) | Token · pill "✓ Served, drinking" · name or Guest tag · line "Next: {shake label}" · muted "Checked in 10:42 am · Served 6 min ago" · primary **"Tea done"** (56 dp) · guest hint (07-B, unchanged) "No app for guests: tap Tea done when they finish." · "⋯" (cancel, as 05). |
| Action | Tea done = 1 tap (`queue-action` `step` with `expectedState` `served`, spec AC-13; `tea_done` stays the member's action, C-5); beat "✓ Tea done"; the card collapses; the shake appears at the end of the Shake tab's New list. Ownership rules do **not** apply (any staff, even one holding an open token). |
| Member taps Done with tea first | The next read drops the card (no notice; normal). A staff tap racing it gets the 05 `state_changed` "Already done on another phone." beat. |
| Empty | Dashed card: **"No teas waiting for Tea done. Members usually tap Done with tea themselves."** |
| a11y summary | "Token 0 1 2, E2E Member, tea served 6 minutes ago, next vanilla, checked in 10:42 am." |

### 2g. Empty, loading, error (changes to 05 §2f)
| State | Copy |
|---|---|
| Loading / first-read failure | unchanged (05). Filter shows and works; counts hidden. |
| Tea, My queue, nothing new and no token of yours | "No new tea tokens. New check-ins appear here." |
| Shake, My queue, empty | "No new shake tokens. A shake joins this queue when its tea is done." |
| Tea / Shake, All, empty | "No tea tokens open right now." / "No shake tokens open right now." |
| My queue empty but colleagues have tokens | the empty card plus a muted line "{n} being made by others. Choose All to see them." (n = Preparing+Ready of this kind by others) |
| Post-serve empty | §2f |

### 2h. Background changes on this phone (polite, never move focus)
| Event (seen by a read, not by this phone's tap) | Behaviour |
|---|---|
| New tokens on the visible tab | 05 announcement, now "New tea token, 0 1 3." / "{n} new tea tokens." |
| Your token was taken over | Your card leaves after the read (no beat). **Notice (sticky):** **"Token {token} was taken over by {name}."** ("by another staff member" if no name). It stays until your next tap anywhere on the Queue (no 8 s timer: you may be away from the phone); announced once, politely. Your "Start preparing" becomes available (arming applies). |
| Your token left the queue for another reason (cancelled by a colleague, day closed) | Notice (8 s, 05 rule): **"Token {token} is no longer in the queue."** |
| A colleague moved their token | Card updates in place in All; no notice. |
| Another phone started the first New token | It leaves New (My queue) or moves to Being made (All); the next New card arms (§0 5); no notice. |

### 2i. Refusals to this phone's taps (card line, focus-only; 05 §2e mechanics)
| Situation (code = architect's) | Card line | Then |
|---|---|---|
| Start on a token another phone started first (`state_changed`, current `preparing`, owner ≠ me) | info "i": **"Already started by {name}."** | beat, card leaves New (My queue) / re-renders as theirs (All) |
| Start while an older New token exists (FIFO, e.g. stale list) | info: **"Token {oldest} is older. Start it first."** | one read; this card loses its button |
| Start while you hold an open token here (stale screen) | info: **"Finish token {mine} first."** | one read |
| Start while you hold an open token at another center (P-2) | info: **"Finish your token at {center} first."** ({center} = `centerName` from the refusal; when the refusal carries no token, C-4: **"Finish your open token first."**) | Elsewhere line (§2c 2) until a read no longer needs it (it clears after 2 min or when the refusal no longer comes) |
| Mark ready / Mark served on a token taken over by someone else | info: **"Token {token} was taken over by {name}."** | beat, card leaves |
| `state_changed` other (05) | "Already updated on another phone. Now: {pill}." / "Already done on another phone." | 05 |
| no answer, rate limit, access, center, session | 05 copy and paths | 05 |

### 2j. Cancel (05 §4, O-4 (a))
- "⋯" → "Cancel visit…" on **every** card: New, yours, colleagues' (All), Post-serve. No ownership check; the 05 sheet, chips, refund rule and copy are unchanged.
- Consequence line gains the Ready case: when either drink is Ready, the line reads **"Both drinks leave the queue, including a drink that is ready. The credit stays used unless you refund it."**
- After cancelling a colleague's token, the colleague's phone shows "Token {token} is no longer in the queue." (§2h). After cancelling your own, your Start becomes available.

### 2k. Guests (07-B)
Guests follow the same states, FIFO and ownership. Guest tag replaces the name; the guest hint shows on Post-serve cards only. "Add guest" is unchanged; a new guest tea joins the end of New (not owned by the creator).

### 2l. Offline and stale (05 §2g unchanged, plus)
Offline: Start, Mark ready, Mark served, Tea done, Take over and "⋯" disabled with "Connect to the internet to update orders."; the filter and tabs still work over the last read; owner names and "Ready n min" stay as last read. Stale ("! Couldn't update…"): buttons stay enabled (the server decides), as 05.

---

## 3. Taps per state change (intent metric 1; Maestro counts these)
| Transition | Where | Taps |
|---|---|---|
| tea/shake New → Preparing (= pick-up) | My queue or All, first New card "Start preparing" | 1 |
| Preparing → Ready | your card "Mark ready" | 1 |
| Ready → Served | your card "Mark served" | 1 |
| tea Served → Tea done (staff) | Post-serve card "Tea done" (+1 tab switch if not on Post-serve) | 1 |
| tea Served → completed (member) | member "Done with tea" | 0 staff |
| Take over | "Take over" → "Take over" | 2 |
| Go to your token on the other tab | "Go to Shake" or the tab | 1 (not a state change) |
| Filter change | segment | 1 (not a state change) |
| Cancel / cancel + refund | 05 | 4 / 5 (unchanged, owner 05 Q-3) |

**Per visit:** 6 staff state taps with member Done with tea (tea 3, shake 3), 7 with staff Tea done; plus tab switches when one person covers both counters. No state change needs more than 2.

testIDs (proposals; the tester's list wins): `queue-filter-mine`, `queue-filter-all`, `queue-tab-postserve`, `queue-card-<kind>-<token>`, `queue-action-<kind>-<token>`, `queue-takeover-<kind>-<token>`, `takeover-confirm`, `takeover-keep`, `postserve-card-<token>`, `postserve-action-<token>`, `queue-goto-mine`, `queue-header-clock`.

---

## 4. Android member: visit status screen (changed) — [B]
`orderStateLabel(kind, state)` changes (member labels; text + glyph, glyph hidden):
| Kind · state | Label | Glyph | Helper |
|---|---|---|---|
| tea `queued` | In queue | ○ | Wait for token {token} at the tea counter. (unchanged) |
| tea `preparing` | Being prepared | ◐ | Your tea is being made. (unchanged) |
| tea `ready` **new** | **Ready, Collect!!** | ● | **Collect your tea at the tea counter.** |
| tea `served` (changed meaning) | **Enjoy your tea** | ✓ | **Tap Done with tea when you've finished.** |
| tea `completed` | Done | ✓ | — (unchanged) |
| shake `locked` | Waiting for tea | ‖ | unchanged |
| shake `queued` / `preparing` | unchanged | | |
| shake `ready` **new** | **Ready, Collect!!** | ● | **Collect your shake at the shake counter.** |
| shake `served` | Served (visit complete screen, unchanged "Enjoy your shake!") | ✓ | — |

- **Done with tea** shows only when tea is `served` (owner O-6 (a)); while tea is Ready the space shows nothing. Copy and behaviour of Done with tea unchanged (05 §3).
- **Spoken text:** the pill's accessible label is "Ready, collect" (the "!!" is not read as "exclamation exclamation"); state-change announcement "Tea: ready, collect." / "Shake: ready, collect." once per transition (existing announcement mechanism).
- **Vibration on Ready:** one vibration when tea or shake becomes `ready` while the screen is focused (owner question Q-5; recommended yes; no native change). Nothing on Served (the member is at the counter).
- Check-in date/time and live clock on the member card: feature 09 (not redesigned here); 11 only changes the labels above.

---

## 5. TV board `/tv/<slug>` (changed) — [B]
| State | Label (verbatim) | Icon | Row style |
|---|---|---|---|
| `queued` | Waiting | queued (as now) | normal |
| `preparing` | Preparing | preparing (as now) | normal |
| `ready` (tea and shake) | **Ready, Collect!!** | the existing filled "served" icon, renamed `ready` | lime text (the 06 `tv-served` style, renamed) |
| `served` | — row not on the board (`tv_board` no longer returns it; owner O-1 (a)) | | |
| anything else | Ask at the counter (unchanged) | unknown | normal |

- `TV_SERVED_TEA_LABEL` "Ready – please collect" and `stateServedShake` "Served" are retired; one label `stateReady` = "Ready, Collect!!" for both kinds.
- **Order:** in **both** columns, Ready rows first (stable), then the rest in returned order (06 did this for tea only).
- **Overflow line** (6 rows per column, per kind): "+{r} more ready" counts hidden `ready` rows; "+{w} more waiting" counts hidden `queued` **and** `preparing` rows (C-6). Shown as **"+{r} more ready · +{w} more waiting"**, each part only when > 0 (one part: "+2 more ready" / "+3 more waiting", the existing copy). So seven forgotten Ready rows still show "+n more waiting" for the Waiting tokens they hide.
- Screen-reader text per row stays "Token 012 Ready, Collect!!".
- Header (center name, date/time, heading "Queue", browser tab title "Queue · …") is feature 09's change; 11 rebases onto it and changes no header copy.
- Real-TV check (06 UX-AC-30) repeats for the new label at viewing distance: "Ready, Collect!!" at 4 vh fits one line beside a 4-digit token in a 43 vw column at 1280 × 720 [Likely: 16 characters ≈ 380 px at 29 px; to confirm on the TV].

---

## 6. Console (08-A) — [B]
**Queue monitor `/console/queue`:**
- Rows = open orders `queued`, `preparing` **and `ready`**; State cell from `staffOrderStateLabel`: "○ New" / "◐ Preparing" / "● Ready".
- Count line: **"{n} open · {q} new · {p} preparing · {r} ready"** (n = q + p + r; zero: "0 open"). Replaces "{n} waiting · {q} in queue · {p} preparing" (test ruling, §11).
- Waiting column unchanged (since `queued_at`). No owner names in the console (tokens only, D-27 spirit; staff names stay on staff phones).
- Context lines: Tea "Also {k} teas served, waiting for Tea done." (unchanged copy; served now means handed over); Shake line unchanged.
- Intro unchanged. Announcement "Updated. Tea counter {n} open, shake counter {m} open." (word "waiting" → "open").

**Daily counts `/console/queue/counts`** (O-7 (a)): hourly waits keep `served_at` (now hand-over = like the paper baseline). New small section after "Waits and visits by hour": h2 **"Made and collected"**, a `<dl>` per kind: **"Tea: made in {3 min 10 s} · collected {40 s} after ready"** / **"Shake: made in … · collected … after ready"** (medians, whole day; "made" = `queued_at` → `ready_at`, "collected" = `ready_at` → `served_at`; "—" with no data). Note (12, muted): **"Made: from joining the queue to Ready. Collected: from Ready to Served. Days before R1.1 have no Ready times."**

---

## 7. Copy deck (new or changed strings, verbatim)
| Key | Copy |
|---|---|
| queue.header.clock | COUNTER · {Mon 21 Dec} · {10:47 am} / a11y: Counter, {Monday 21 December}, {10:47 am} |
| queue.filter | Show / My queue / All |
| queue.tabs | Tea · {n} / Shake · {n} / Post-serve · {n} / Tea counter, {n} tokens / Tea counter, 1 token / Shake counter, {n} tokens / Shake counter, 1 token / Post-serve, {n} teas waiting for Tea done / Post-serve, 1 tea waiting for Tea done / Tea / Shake / Post-serve |
| queue.heading | Tea queue / Shake queue / Post-serve / Tea queue, {n} tokens / Tea queue, 1 token / Shake queue, {n} tokens / Shake queue, 1 token / Post-serve, {n} teas / Post-serve, 1 tea |
| queue.plural (rule) | Spoken tab labels and heading labels use the singular noun at n = 1 ("1 token", "1 tea") and the plural for every other n, including 0 ("0 tokens", "0 teas"). Visible badges ("Tea · 1") have no noun and are unchanged. (B9 ruling, §13) |
| queue.sections | Your token / New · {n} / Being made · {n} / a11y: New, {n} tokens / Being made, {n} tokens |
| queue.states (staff pills) | New / Preparing / Ready / Served, drinking |
| queue.actions | Start preparing / Starting… / ✓ Preparing / Mark ready / Marking ready… / ✓ Ready / Mark served / Marking served… / ✓ Served / Tea done / Saving… / ✓ Tea done / Finish token {mine} first / {action}, token {digits} |
| queue.card | Checked in {10:42 am} / You started this / You took this over / With {name} / With another staff member / Waiting {n} min / Waiting under 1 min / Preparing {n} min / Preparing under 1 min / Ready {n} min / Ready under 1 min / In line. Start the oldest token first. / You can start the next token after you mark token {mine} served. / Finish token {mine} first. |
| queue.card.a11y | started by you / taken over by you / with {name} / checked in {10:42 am} / preparing {n} minutes / ready {n} minutes / in line |
| queue.elsewhere | Your token: {Shake} {012} · {Ready} / Go to {Shake} / Go to your {shake} token {digits} / You have an open token at {center}. |
| queue.takeover | Take over / Take over token {digits} from {name} / Take over token {token} from {name}? / {name}'s phone will stop showing it. You will finish it: mark it ready. / …: mark it served. / Keep with {name} / Taking over… / ✓ Yours / Token {token} is yours now. / Finish token {mine} first. Nothing was changed. / Token {token} has already moved on. Nothing was changed. / Token {token} was already taken over by {name}. Nothing was changed. / another staff member |
| queue.postserve | Next: {shake} / Served {n} min ago / Served under 1 min ago / No teas waiting for Tea done. Members usually tap Done with tea themselves. |
| queue.empty | No new tea tokens. New check-ins appear here. / No new shake tokens. A shake joins this queue when its tea is done. / No tea tokens open right now. / No shake tokens open right now. / {n} being made by others. Choose All to see them. |
| queue.notice | Token {token} was taken over by {name}. / Token {token} is no longer in the queue. |
| queue.refusal | Already started by {name}. / Token {oldest} is older. Start it first. / Finish token {mine} first. / Finish your token at {center} first. / Finish your open token first. / Token {token} was taken over by {name}. |
| queue.announce | New tea token, {digits}. / {n} new tea tokens. / New shake token, {digits}. / {n} new shake tokens. |
| cancel.consequence.ready | Both drinks leave the queue, including a drink that is ready. The credit stays used unless you refund it. |
| member.states | Ready, Collect!! / Collect your tea at the tea counter. / Collect your shake at the shake counter. / Enjoy your tea / Tap Done with tea when you've finished. / a11y: Ready, collect / Tea: ready, collect. / Shake: ready, collect. |
| tv | Waiting / Preparing / Ready, Collect!! / +{r} more ready / +{w} more waiting / +{r} more ready · +{w} more waiting |
| console.monitor | {n} open · {q} new · {p} preparing · {r} ready / 0 open / ○ New / ◐ Preparing / ● Ready / Updated. Tea counter {n} open, shake counter {m} open. |
| console.counts | Made and collected / Tea: made in {t} · collected {c} after ready / Shake: made in {t} · collected {c} after ready / Made: from joining the queue to Ready. Collected: from Ready to Served. Days before R1.1 have no Ready times. |

Unchanged and reused: every 05 cancel/refund/Not served string, 07-B guest strings, 05 status line, access and session copy.

---

## 8. Components (parallel-overlap impact)
| Component | Where | New / changed | Overlap |
|---|---|---|---|
| `QueueFilter` (segmented radiogroup) | `apps/mobile/src/components/queue/` | **new** | none |
| `TakeOverSheet` (on shared `BottomSheet`) | same | **new** | none |
| `PostServeCard` | same | **new; replaces `WaitingForTeaCard`** | none |
| `ElsewhereLine` | same | new (small) | none |
| `HeaderClock` (live date + time) | `apps/mobile/src/components/` | **new shared** — proposed shared with 09's member live clock | **09 overlap:** if 09 builds a clock first, 11 reuses it (one component, one format) |
| `QueueScreen`, `QueueOrderCard`, `CounterTabBar` | queue/ | changed: 3 tabs, filter, sections, ownership lines, arming, takeover | **10 overlap** (shake ice on the shake card; 10 merges first, 11 rebases) |
| `staffOrderStateLabel`, `orderStateLabel`, `errorCopy` (`queue` surface) | `packages/domain` | changed | 09 changes combo copy in the same package (different functions) |
| `tv-labels.ts`, `tv-board-logic.ts` | `apps/web/lib/` | changed: ready label/icon/sort/overflow | **09 overlap** (TV header, title) |
| `queue-monitor-logic.ts`, monitor + counts pages | `apps/web` | changed | none |
| `VisitStatusScreen` | mobile | changed (labels, vibration on ready) | **09 overlap** (check-in time + clock on the same card) |

---

## 9. UX acceptance criteria ([B]; ♿ = accessibility; fixtures: E2E Center, staff "E2E Staff A"/"E2E Staff B" = two staff at E2E Center (Maestro: `…00002` + a `queue.js` pool staff, C-1), pool members `+91 90000 6xxxx–9xxxx`; doubles = jest-expo)
- **UX-AC-1** Given three New teas 011, 012, 013 and E2E Staff A with no open token, when the Tea tab shows in My queue, then only 011 has an enabled "Start preparing"; 012 and 013 have no primary and show "In line. Start the oldest token first."; every card shows "Checked in {time}".
- **UX-AC-2** Given E2E Staff A taps "Start preparing" on 011, then "Starting…" shows, then "✓ Preparing" for 800 ms, then 011 shows under "Your token" with "You started this", pill "Preparing" and "Mark ready"; 012's primary reads "Finish token 011 first" (disabled) with "You can start the next token after you mark token 011 served."
- **UX-AC-3** (arming, jest-expo fake timers) Given 011 leaves the first place by any route, then 012's "Start preparing" is disabled for 800 ms and a press in that window sends nothing; after 800 ms it is enabled (if the user has no open token).
- **UX-AC-4** (Maestro tap count) Given a pool member's check-in, when Staff A taps Tea "Start preparing", "Mark ready", "Mark served", the member taps "Done with tea", then Staff A taps Shake, "Start preparing", "Mark ready", "Mark served", then each state change took exactly 1 tap, 6 staff state taps were made, and the visit leaves every tab; the member screen shows "Enjoy your shake!".
- **UX-AC-5** (Maestro) As UX-AC-4 but the member does not tap; Staff A opens Post-serve and taps "Tea done": 7 staff state taps; the shake appears at the end of Shake "New".
- **UX-AC-6** Given Staff A holds Shake 020 (Ready) and opens the Tea tab, then the line "Your token: Shake 020 · Ready" with "Go to Shake" shows; one tap on it selects the Shake tab with 020 under "Your token".
- **UX-AC-7** Given Staff B holds tea 015 (Ready, 9 min), when Staff A selects All, then "Being made" lists 015 with "With E2E Staff B", "Ready 9 min" and "Take over" and no Mark served; My queue does not list 015.
- **UX-AC-8** Given Staff A has no open token, when A taps "Take over" on 015, then the sheet shows "Take over token 015 from E2E Staff B?", the consequence "…You will finish it: mark it served.", "Take over" and "Keep with E2E Staff B"; tapping "Take over" (2nd tap) sends one request; on success the card shows "You took this over" and "Mark served", toast "Token 015 is yours now.", focus on "Mark served".
- **UX-AC-9** Given Staff A holds a token, then every "Take over" is disabled with "Finish token {mine} first." under it; given the double answers the "already holds a token" refusal, then "Finish token {mine} first. Nothing was changed." shows in the sheet, focused.
- **UX-AC-10** Given Staff B's phone shows 015 as "Your token" and A takes it over, when B's next read lands, then 015 leaves B's list without a beat and the notice "Token 015 was taken over by E2E Staff A." shows, is announced once, does not take focus, and stays until B's next tap; given B taps "Mark served" on a stale 015 before the read, then the card line reads "Token 015 was taken over by E2E Staff A." and the card leaves after the beat.
- **UX-AC-11** Given two phones tap "Start preparing" on 011 together, then exactly one shows "✓ Preparing"; the other shows "Already started by {name}." focused and the card leaves its My queue after the beat.
- **UX-AC-12** Given a stale list where the double answers the FIFO refusal for 012, then "Token 011 is older. Start it first." shows focused and a re-read runs.
- **UX-AC-13** Given a visit with tea `served` and shake `locked`, then it appears only on Post-serve (not on Tea, not on Shake) with "✓ Served, drinking", "Next: Vanilla", "Served {n} min ago" and "Tea done"; a staff member holding an open token can still tap "Tea done"; given a guest, the guest tag and "No app for guests: tap Tea done when they finish." show; given none, "No teas waiting for Tea done. Members usually tap Done with tea themselves." shows.
- **UX-AC-14** Given any card (New, yours, a colleague's in All, Post-serve), then "⋯" → "Cancel visit…" opens the 05 sheet; given a Ready drink, the consequence reads "Both drinks leave the queue, including a drink that is ready. The credit stays used unless you refund it."; after Staff A cancels B's token, B's phone shows "Token {token} is no longer in the queue.".
- **UX-AC-15** Given the member status screen with tea `ready`, then the tea pill reads "Ready, Collect!!" with "Collect your tea at the tea counter." and no "Done with tea"; when tea becomes `served`, then "Enjoy your tea", "Tap Done with tea when you've finished." and the "Done with tea" button show; shake `ready` reads "Ready, Collect!!" with "Collect your shake at the shake counter.".
- **UX-AC-16** (Vitest + Playwright) Given `tv_board` rows tea 011 queued, 012 preparing, 013 ready and shake 020 ready, then the TV shows "Waiting", "Preparing", "Ready, Collect!!" (both columns), Ready rows first in each column; given 013 becomes `served`, then 013 is absent from the next render; no "Ready – please collect" or "Served" text exists anywhere on the board.
- **UX-AC-17** (Vitest) Given 8 tea rows of which 7 are ready and 1 queued, then the column shows 6 ready rows and the overflow reads "+1 more ready · +1 more waiting".
- **UX-AC-18** (Playwright) Given an open `ready` tea, then the console monitor lists it with "● Ready", the count line reads "1 open · 0 new · 0 preparing · 1 ready"; Daily counts shows "Made and collected" with "Tea: made in … · collected … after ready".
- **UX-AC-19** Given offline, then Start, Mark ready, Mark served, Tea done, Take over and "⋯" are disabled with "Connect to the internet to update orders."; the filter and tabs still switch; nothing is sent on reconnect.
- **UX-AC-20 ♿** (jest-expo + manual TalkBack) Given the Queue, then the TalkBack order is: banner → header clock ("Counter, Monday 21 December, 10:47 am") → center name → Add guest → Change → More → status line → notice → filter radiogroup "Show" (My queue checked) → heading "Tea queue, {n} tokens" → section headings and cards (summary → primary or Take over → "More for token …") → tab bar (3 tabs, `selected` on one); glyphs are not read; "Ready, Collect!!" is read as "Ready, collect".
- **UX-AC-21 ♿** Given every new control, then filter segments, Take over, "Go to Shake", Keep/Close in the take-over sheet are ≥ 48 dp; queue primaries ≥ 56 dp; tabs ≥ 64 dp; the selected filter segment and tab differ by fill + bold + `checked`/`selected` (not colour alone); new pairs (paper on green, ink on paper with green border, ink on line for disabled "Finish token … first") are ≥ 4.5:1.
- **UX-AC-22 ♿** Given a tap that is refused, then focus moves to that card's (or sheet's) line and nothing is announced; given a background takeover, new token or colleague change, then it is announced politely once and focus does not move; given the take-over sheet, focus starts on the title, is trapped, hardware back closes, and focus returns to "Take over" (or the card summary if the card is gone).
- **UX-AC-23 ♿** Given a 320 dp render at 200 % font, then the three tab labels wrap without truncation and the bar grows, the filter segments wrap their text inside ≥ 48 dp targets, the header clock wraps, cards' "Checked in … · With E2E Staff B" lines wrap without ellipsis, the last card is not covered by the bar, and the take-over sheet scrolls with "Take over" reachable.
- **UX-AC-24** (D-51) Given any `wellnesspass://` link with params (e.g. `?filter=all&token=012`), then the Queue opens on Tea / My queue, renders no param and sends nothing.

---

## 10. What 11-A must give the UI (names are the architect's)
- `staff_queue` per order: owner present yes/no, `is_mine`, owner display name (D-24 helper, O-5 (a)), `*_preparing_at`/`*_ready_at`/`*_served_at` (spec AC-19; 38 columns) for "Preparing n min", "Ready n min", "Served n min ago", and the Being-made order.
- Refusal codes with bodies: FIFO (+ oldest token number), "you hold an open token" (`open_token_exists` + token, kind, `centerName`; all null on a race → fallback copy, C-4), "not the owner / taken over" (+ current owner name if the function may return it; else the screen re-reads and names from the read), takeover "already taken over" and "moved on".
- `tv_board` states `queued`/`preparing`/`ready` only; `my_visits` with `ready` for the member.
- Console reads accept `ready`; daily counts get `ready_at`.

## 11. Existing tests this design changes (for the spec's owner ruling list)
05 `QueueScreen`/`CounterTabBar`/`QueueOrderCard`/`WaitingForTeaCard` tests (pill "In queue" → "New", "orders" → "tokens", Waiting-for-tea section → Post-serve tab, 2 tabs → 3); `orderLabels` tests (tea served label, new ready rows, "●" → "✓" for served drinking); 05 Maestro tap-count flow (5 → 6/7 taps); 06 `tv-labels`/`tv-board-logic` tests (served labels, tea-only served sort, overflow copy); 08-A monitor count line and announcement ("waiting" → "open"); 07-B guest waiting-card tests (move to Post-serve). Each is a behaviour change approved by the owner's decisions, not a weakening.

## 12. Proposed ui-reference additions (orchestrator/owner applies)
1. Segmented filter (Android): radiogroup, ≥ 48 dp segments, selected = green fill + paper text + bold + `checked`.
2. Ownership lines: "You started this" / "With {name}", words not colour.
3. Arming: a primary that moves into a tapped position stays disabled 800 ms.
4. "Ready, Collect!!" + "●" is the single Ready vocabulary across member, TV and console.

## 13. Designer rulings during build
**Designer B9 ruling (24 Dec 2026; owner default (standing instruction 22 Dec 23:09))**
- **N-4 singular tab labels.** The spoken Queue tab labels follow the QueueScreen headings: singular at n = 1, plural for every other n including 0. Exact strings: "Tea counter, 1 token" / "Shake counter, 1 token" / "Post-serve, 1 tea waiting for Tea done"; otherwise "Tea counter, {n} tokens" / "Shake counter, {n} tokens" / "Post-serve, {n} teas waiting for Tea done". Headings use the same rule ("Tea queue, 1 token", "Post-serve, 1 tea"). Visible badges ("Tea · {n}") are unchanged. Updated in §2b and §7 (`queue.tabs`, `queue.heading`, `queue.plural`). Reason: "1 tokens" reads as an error to TalkBack users, and the tabs and headings should use the same rule.
- **N-6 take-over sheet after no answer.** While "! We couldn't confirm this change. Try again to check." shows, "Keep with {name}", Close and hardware back stay enabled (only the in-flight request disables inputs, §2e Busy). Closing the sheet drops the retry key (the request may or may not have landed) and the Queue re-reads at once (one read, outside the poll timer), so the card shows the true owner without waiting for the next poll. No toast, no beat and no announcement on that read. Focus returns as in UX-AC-22 ("Take over", or the card summary if the card has gone or is now yours). Reason: staff must never be trapped in a sheet at the counter; the server state is safe either way (compare-and-set on the expected owner), and the immediate re-read means the screen does not rely on the next poll to correct itself.
