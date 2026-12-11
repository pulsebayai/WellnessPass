# 06 tv-display: UX section (designer, Stage 2)
Author: designer · Date: 2026-12-11 · Status: draft for the spec gate · Merged into spec.md by the orchestrator.
Inputs: intent.md (approved; owner decisions 11 Dec), architecture.md (TV rule, Order states, D-46, D-57, D-59), ui-reference.md, 05 spec (AC-19, AC-19a, Polling contract, §2a status line), `apps/web/app/tv/[center]/page.tsx` + `clock.tsx`, `apps/web/app/globals.css`, `@wp/domain` `orderLabels.ts`, `queue.ts`, `checkin.ts` (`formatToken`), `apps/web/e2e/tv.spec.ts`.

Labels: [Certain] = read in the repo or decided by the owner · [Likely] = strong inference · [Uncertain] = needs a check on the real TV or an owner answer.

## 0. Design rules for this screen
1. **One screen, no input.** Nobody touches the board after it opens. It has no button, link or focusable element. The remote's keys do nothing [Certain: owner].
2. **Read from a distance.** Sizes are set in viewport-height units (`vh`), so the board looks the same physical size on one TV, whether its browser renders at 1920×1080 or 1280×720. Both are 16:9, so the layout and the number of rows are identical at both. Pixel values below are the result at each size [Certain: arithmetic].
3. **Old-engine safe** [Likely: TV built-in browser, model unknown]:
   - system fonts only;
   - no CSS animation, transition or transform motion; state changes are instant;
   - icons are inline SVG, not font glyphs (○ ◐ ● ✓ may be missing from an old TV font and show as boxes);
   - every `vh` size has a `px` fallback declared before it (`font-size: 58px; font-size: 8vh;`), so an engine without `vh` gets the 720p layout;
   - no reliance on Tailwind v4 output for the TV page (see Open question Q1).
4. **Overscan.** All content sits inside a 5 % safe margin on every side (5vw left/right, 5vh top/bottom). The ink background runs to the screen edge [Likely: covers common TV overscan of 2.5–5 %].
5. **Never stale as current.** Tokens are shown only while the last good read is ≤ 2 × `tv_poll_interval_ms` old (`pollIsStale`). After that the token rows are removed, not dimmed [Certain: owner].
6. **No personal data, no center name, no oracle.** The board shows token numbers, counter (column), state text and icon, the clock and the connection line. Nothing else. An unknown or inactive center renders exactly like an open center with an empty queue [Certain: owner, D-47, AC-19].
7. **Status = text + icon, never colour alone** (architecture accessibility rule). Each state has its own word and its own icon shape.
8. **English only. No sound. No scrolling or paging at TV sizes** [Certain: owner].
9. The board shows no times other than the clock and the connection line. `queued_at` and `state_changed_at` are not displayed (no wait times on a public screen) [Likely; not requested].

## 1. Purpose and entry

**Purpose.** Members waiting near the counters see whether their token is waiting, being prepared or served, without asking staff (PRD DSP-01). Staff see that their taps reach the TV.

**Who opens it.** Counter staff or the center admin, once, on the TV's own browser, with the remote [Certain: owner O-5].

**Entry points.**
- Typing the address `https://<web domain>/tv/<slug>` in the TV browser's address bar, with the remote's on-screen keyboard. The slug is the center's QR/TV id (the same one printed in the center QR, D-47).
- Afterwards: the TV browser's bookmark / home page / "reopen last page". Most TV browsers reopen the last page after power on [Uncertain: depends on the model].
- No link from the console or the app in 06. A TV cannot scan a QR, so a QR does not help here.

**Typing constraint.** Typing with a remote is slow (one letter per several key presses). The domain is the long part, not the path. Proposal:
- keep the path as `/tv/<slug>` (no new short route; a 1-letter saving is not worth a second URL to test and protect);
- the center admin gets a one-page **TV set-up sheet** (release doc, written with the release checklist), with the full address printed large for that center and these steps:
  1. Switch on the TV and open its web browser.
  2. Open the address bar and type the address exactly as printed.
  3. Save it as a bookmark or home page. Use the browser's full-screen option if it has one.
  4. Check the bottom line reads "Live · updated …" and the seconds change every few seconds.
  5. Check it is the right center: when the first member checks in, their token must appear under **Tea** within a few seconds, the same as on the staff phone. (A mistyped address shows an empty board, by design; see Conflict 3.)
  6. In the TV's settings, switch off auto power-off, sleep timer, screen saver and "no signal/no input" standby, so the TV does not turn off during the day.
  7. Switch the TV off at closing time.

## 2. Layout

Order top to bottom (also the reading order in the DOM):
1. **Header** (7vh): left "Wellness Pass" eyebrow (lime) + h1 "Token board" (cream); right the clock (existing `Clock`, Asia/Kolkata, HH:MM).
2. **Two columns**, equal width (43vw each, 4vw gap): **Tea** on the left, **Shake** on the right. Each column:
   - column heading h2 "Tea" / "Shake" (lime, 6.5vh band, 0.4vh lime rule under it);
   - up to **6 token rows** (10.5vh each);
   - one reserved **overflow line** (5vh): "+N more waiting", or empty. The slot is always reserved so rows never jump.
3. **Connection line** (4vh), full width at the bottom: icon + "Live · updated 10:42:07" or "Reconnecting… · last updated 10:42:07".

**Token row** (left to right, one line):
- token digits (`formatToken`, e.g. `012`, `1000`), bold, tabular figures, right-aligned in a fixed box wide enough for 4 digits, so all status icons line up;
- status icon (inline SVG, 4.5vh square, `aria-hidden`);
- status text (4vh). The status text may wrap to a second line inside the row height; the token never wraps or is cut.

### 2a. Wireframe, 1920×1080 (px values in brackets)
```
┌───────────────────────────── screen edge (ink to the edge) ─────────────────────────────┐
│  5vh safe margin [54]                                                                    │
│  ┌──────────────────────── safe area 90vw × 90vh [1728 × 972] ───────────────────────┐   │
│  │ WELLNESS PASS  Token board                                               10:42   │ 7vh [76]
│  │                                                                                   │ 1.5vh
│  │ Tea                                          Shake                                │ 6.5vh [70]
│  │ ═══════════════════════════════════          ════════════════════════════════════ │
│  │   007  ◐  Preparing                            003  ◐  Preparing                  │ 10.5vh [113] each
│  │   008  ○  Waiting                              005  ○  Waiting                    │
│  │   009  ○  Waiting                              006  ●✓ Served                     │
│  │   010  ○  Waiting                                                                 │
│  │   011  ○  Waiting                                                                 │
│  │   012  ○  Waiting                                                                 │  6 rows = 63vh
│  │   +4 more waiting                                                                 │ 5vh [54]
│  │ (•) Live · updated 10:42:07                                                       │ 4vh [43]
│  └───────────────────────────────────────────────────────────────────────────────────┘   │
│  5vh safe margin                                                                         │
└──────────────────────────────────────────────────────────────────────────────────────────┘
Columns: 43vw [826] each, gap 4vw [77]. Total height 97vh incl. margins (3vh slack).
```
### 2b. Wireframe, 1280×720
Same picture, same proportions, same 6 rows per column. Pixel values: margins 64 × 36; header 50; column heading band 47; row 76; overflow line 36; connection line 29; column width 550.

### 2c. Type sizes and how they were chosen
| Element | Size | 1920×1080 | 1280×720 | px fallback (no `vh`) |
|---|---|---|---|---|
| Token digits | 8vh, bold, tabular | 86 px (digit ≈ 62 px tall) | 58 px (digit ≈ 41 px) | 58 px |
| Status text | 4vh | 43 px | 29 px | 29 px |
| Status icon | 4.5vh square | 49 px | 32 px | 32 px |
| Column heading | 5vh, bold | 54 px | 36 px | 36 px |
| h1 "Token board" / clock | 4.5vh | 49 px | 32 px | 32 px |
| Overflow line | 3.5vh | 38 px | 25 px | 25 px |
| Connection line | 2.8vh | 30 px | 20 px | 20 px |
| Panel title ("Reconnecting…") | 6vh, bold | 65 px | 43 px | 43 px |
| Panel body | 3.5vh | 38 px | 25 px | 25 px |

How chosen:
- A digit is about 0.7 of the font size, so 8vh type gives digits about 5.6 % of the screen height. On a 43" TV (screen ≈ 54 cm tall) that is ≈ 3.0 cm; on 55" ≈ 3.8 cm; on 32" ≈ 2.2 cm [Certain: arithmetic].
- A common signage rule of thumb is ≈ 2.5 cm of letter height per 3 m of viewing distance [Uncertain: rule of thumb, not a standard]. So 8vh reads to ≈ 3.5 m on 43" and ≈ 4.5 m on 55".
- The width check uses the longest label ("Ready – please collect", alternative A2/A3): 4-digit token box + icon + label ≈ 93 % of the column at 4vh. It fits on one line in a typical sans font; a wider TV font wraps to two lines, which the row allows.
- Rows: 90vh safe height − header, headings, overflow and connection line (34vh) leaves 63vh = 6 rows of 10.5vh.
- Alternative for a longer distance: 10vh tokens (digit ≈ 3.8 cm on 43", ≈ 4.4 m) with **5 rows** per column. This is one constant pair; the owner picks after the real-TV check (Conflict 2).
- Non-16:9 viewports (browser bars take height, or a 4:3 browser window): sizes follow height, the columns follow width. From 4:3 to wider than 16:9 nothing overflows horizontally: a 4-digit token at 8vh needs ≈ 14 % of the width at 4:3, and the status text wraps if needed [Likely].

**What the owner must check on the real TV** (release gate, O-10):
1. The browser opens `/tv/<slug>` and the board appears (not the fallback text).
2. From the farthest point of the queue line, a person reads a 3- and a 4-digit token and its status word. Record the distance in metres and the screen size.
3. Nothing is cut at the screen edges (overscan): the clock, the "Shake" heading and the connection line are fully visible.
4. The icons show as shapes, not empty boxes.
5. The page has no scrollbar and the browser's own bars hide or are acceptable.
6. The TV does not switch itself off or start a screen saver within 4 h with no remote input.
7. A pointer cursor, if the TV shows one, can be moved off the board area or disappears.

### 2d. Colours (existing tokens only, `globals.css` `@theme`)
| Use | Foreground | Background | Contrast |
|---|---|---|---|
| Page and board background | — | ink `#173b32` | — |
| Token digits, waiting/preparing status, h1, clock, connection line | cream `#f6f6ef` | ink | **10.96 : 1** [Certain: computed WCAG 2.x] |
| Column headings, "Wellness Pass" eyebrow, served row (token + status text + icon) | lime `#c8df85` | ink | **8.13 : 1** [Certain] |
| Reconnecting / Starting panel | ink `#173b32` | lime `#c8df85` | **8.13 : 1** [Certain] |
| Fallback text (no JS) | cream | ink | 10.96 : 1 |

Rule: every text on the board is ≥ 7 : 1. `muted`, `green` and `danger` are not used on ink (too low). The served row's lime is an extra cue only; its word and icon already differ.

### 2e. Status icons (inline SVG, `aria-hidden="true"`, `focusable="false"`)
| State | Shape | Why |
|---|---|---|
| queued | hollow ring | "not started" (same idea as 04/05 `○`) |
| preparing | circle, left half filled | "in progress" (`◐`) |
| served | filled circle with a check cut out | "done/ready" (`●` + `✓`) |
| unknown state (defensive) | ring with "i" | matches 04 `Ask at the counter` |
| connection live | small filled dot | — |
| connection reconnecting / panel | ring with a gap (static, no spin) | — |

## 3. Components

**Reused, unchanged in behaviour:**
- `Clock` (`apps/web/app/tv/[center]/clock.tsx`, `data-testid="tv-clock"`, Asia/Kolkata, updates every 10 s). Only its size class changes to the header size [Certain].
- `@wp/domain` (import only, no change, so the Android E2E build stays warm): `formatToken`, `pollIsStale`, `normalizePollInterval`, `DEFAULT_POLL_INTERVAL_MS`, `SETTINGS_REFRESH_MS` [Certain].
- Colour tokens from `globals.css` [Certain].
- Root layout `lang="en"` [Certain: `app/layout.tsx`].

**Not reused:** 05's `ConnectionStatusLine` is React Native (Android). The TV needs a web version. 04/05 `orderStateLabel` / `staffOrderStateLabel` wording is for phones ("In queue", "Being prepared", "Served, drinking"); the TV gets its own short public words (copy table) [Certain: owner, labels in `apps/web/lib`].

**New, TV-only (not shared, so no overlap with 07/08):**
- `apps/web/lib/tv-labels.ts`: state → `{ label, icon }` for the TV, plus the copy strings below.
- Under `apps/web/app/tv/[center]/`: board, column, row, status icon, connection line, panel. Names are the builder's choice.

**No new shared component is proposed.** Nothing here touches the console, the app or `packages/**`.

## 4. Copy (every string)
Dash in the served alternative is the owner's en dash (U+2013) with spaces. "…" is U+2026. "·" is U+00B7.

| Key | Text | Where |
|---|---|---|
| tv.title | `Token board · Wellness Pass` | `<title>` (no center name, no slug) |
| tv.eyebrow | `Wellness Pass` | header |
| tv.heading | `Token board` | h1 |
| tv.column.tea | `Tea` | h2 |
| tv.column.shake | `Shake` | h2 |
| tv.state.queued | `Waiting` | row |
| tv.state.preparing | `Preparing` | row |
| tv.state.served | **Option A (default):** `Served` · **A2:** `Ready – please collect` (both columns) · **A3:** tea `Ready – please collect`, shake `Served` (Conflict 1) | row |
| tv.state.unknown | `Ask at the counter` | row, for any state value outside the contract (defensive) |
| tv.row.srPrefix | `Token ` | visually hidden, before the digits, so a screen reader reads "Token 012, Waiting" |
| tv.empty | `No tokens waiting` | column body when the column has 0 rows |
| tv.overflow | `+{n} more waiting` (n ≥ 1; `+1 more waiting` for one) | overflow line |
| tv.conn.connecting | `Connecting…` | connection line before the first good read |
| tv.conn.live | `Live · updated {time}` | connection line after a good read |
| tv.conn.reconnecting | `Reconnecting… · last updated {time}` | after a failed read (and while stale), if there was a good read |
| tv.conn.reconnectingNoTime | `Reconnecting…` | a read failed and there was never a good read |
| tv.panel.starting.title | `Starting the board…` | panel before the first good read |
| tv.panel.starting.body | `Token numbers will show here in a moment.` | same |
| tv.panel.stale.title | `Reconnecting…` | panel when stale |
| tv.panel.stale.body | `Token numbers will show again when the connection is back.` | same |
| tv.panel.stale.help | `Please ask at the counter.` | same |
| tv.fallback.title | `The live board can't run in this browser.` | static fallback (no JS, failed or too old) |
| tv.fallback.body | `Please ask at the counter for your token.` | same |
| tv.fallback.staff | `Staff: open this page in a newer browser. See the TV set-up sheet.` | same |
| tv.clock.placeholder | `--:--` | existing, before the clock starts |

`{time}` = the time of the last good read, Asia/Kolkata, 24-hour with seconds, `10:42:07` (same clock style as the existing TV clock, which is 24-hour; seconds show that the line is moving every 2 s). Not "am/pm" like 05's phone line, on purpose: the TV clock beside it is 24-hour.

No 05 "Couldn't update" / "Try again": the TV has no button and nobody to press it.

## 5. States

All states keep: header, clock, the two column headings, the connection line. The board root carries `data-state` = `starting | live | stale | fallback` for tests (§8).

| # | State | When | Columns show | Connection line |
|---|---|---|---|---|
| S1 | **First load (starting)** | page loaded, no good read yet, < 2 × interval since start, no failed read | one lime panel across both columns: "Starting the board…" / "Token numbers will show here in a moment." No rows, no "No tokens waiting" (we don't know yet) | `Connecting…` |
| S2 | **Empty queue** | good read, 0 rows for a column | that column: "No tokens waiting" (cream, 4vh, near the top of the column); overflow slot empty | `Live · updated {time}` |
| S3 | **Normal** | good read, 1–6 rows in a column | rows in the order below; overflow slot empty | `Live · updated {time}` |
| S4 | **Overflow** | > 6 rows for a column | first 6 rows; overflow line `+{n} more waiting`, n = the open (waiting/preparing) rows of that column not shown | Live |
| S5 | **Served linger** | the read returns a served row (server keeps it for `tv_served_linger_s`, default 60 s) | the row in lime with the served icon and the served word (Option A/A2/A3). It leaves at the first read after the linger. The TV does no linger filtering of its own [Certain: 05 Polling contract] | Live |
| S6 | **Reconnecting (not yet stale)** | the latest read failed, the last good read is ≤ 2 × interval old | rows from the last good read stay (still within the freshness rule) | `Reconnecting… · last updated {time}` |
| S7 | **Stale** | last good read > 2 × interval old (`pollIsStale`), for any reason: network down, server error, browser offline, timers throttled | **all token rows, empty lines and overflow lines are removed from the DOM**; one lime panel across both columns: "Reconnecting…" / "Token numbers will show again when the connection is back." / "Please ask at the counter." | `Reconnecting… · last updated {time}` (or `Reconnecting…` if never updated) |
| S8 | **Back online** | first good read after S6/S7 | panel removed at once; rows rendered from that read only (never the old rows); no fade | `Live · updated {time}` |
| S9 | **JS disabled, failed or too old (fallback)** | no script runs (`<noscript>`), or the board has not started within 20 s of load | static text only: `tv.fallback.title` (6vh), `.body` (3.5vh), `.staff` (2.8vh); header with "Token board" stays; no rows, no clock time (`--:--` or hidden) | none |
| S10 | **Unknown or inactive center** | `tv_board` returns 0 rows | **identical to S2**: both columns "No tokens waiting", Live line. Same HTTP status, same title, same DOM apart from times [Certain: owner] | Live |
| S11 | **Tab hidden / returned** | browser tab or app hidden (`visibilityState`) | polling pauses. On return: one read at once. If the last good read is older than 2 × interval at return, S7 shows until that read succeeds (normally < 1 s), then S8 | as S6–S8 |
| S12 | **Very long open** | the page runs all day, every day | see §5b | Live |
| S13 | **Mobile / narrow** | viewport width < 640 px (someone opens the link on a phone) | see §5c | Live |

**Row order inside a column.**
- Option A: exactly the order the read returns (open rows first by `queued_at`, then served rows) [Certain: AC-19 order].
- Options A2/A3: "Ready – please collect" rows move to the top of their column (otherwise the returned order is kept), so overflow never hides a "collect" call. Overflow still counts only hidden waiting/preparing rows.
- A token can be in only one column at a time (the shake joins the queue only when the tea is completed, and completed tea is not returned) [Likely: architecture Order states + AC-19].

**Rows the board does not get.** `locked`, `completed` and `cancelled` orders never arrive (AC-19), so the TV never shows "cancelled". A cancelled token simply leaves the board at the next read.

**200-row cap.** The read returns at most 200 rows. The overflow count is then a lower bound. Not reachable at one center in R1 [Likely]; no extra copy.

### 5a. Fallback mechanics (S9)
- The server HTML contains no token data (SSR must not render tokens: with no JS they would never update, so they would be stale as current).
- The server HTML shows S1's panel by default. If no client script has started the board within 20 s (script failed, engine too old), the text becomes the fallback (S9). With JS disabled, `<noscript>` shows S9 at once.
- How the 20 s switch is done (old-engine-safe inline ES5 script, or CSS) is the architect's choice (Q1).

### 5b. Very long open (burn-in, memory)
- **Pixel shift (proposed, cheap):** every 10 minutes the whole safe-area content moves to the next of 4 positions (offsets 0/0, 6/0, 6/6, 0/6 CSS px), instantly, no animation. It stays inside the 5 % margin. This reduces static image retention of the headings on OLED/plasma panels; LCDs barely need it [Likely]. The owner may drop it (Q3).
- The clock (every 10 s) and the connection line time (every poll) change anyway.
- **Daily reload:** see Conflict 4 (owner decides).
- Out of 06: dimming or blanking the screen on a schedule, any moving screensaver.
- Release-gate check: the TV's own auto-standby is off (set-up sheet step 6).

### 5c. Mobile / narrow (< 640 px wide, or portrait)
- Same data, same copy, no personal data (it is the same public page).
- Columns stack: Tea above Shake. Each still shows at most 6 rows + overflow line.
- Token digits 40 px, status 18 px, headings 24 px; ≥ 7 : 1 as on the TV.
- Vertical scrolling is allowed only here; never horizontal scrolling.
- At ≥ 640 px wide in landscape, the TV layout applies.

## 6. Accessibility decisions
- **No live region.** Nobody operates the board, and screen readers are not used on a TV. A region that changes every 2 s would talk without pause for anyone who opens the link on a phone with a screen reader. Members get spoken updates in their own app (04 status screen). So no element inside the board has `aria-live`, `role="status"`, `role="alert"` or `role="log"`. (Next.js's own route announcer outside the board is not ours and is not counted.)
- **Structure instead:** `<main>`; h1 "Token board"; one `<section>` per column labelled by its h2; tokens as `<ul>`/`<li>`; each row reads "Token 012, Waiting" (visually hidden prefix, icon hidden, status text visible).
- **No focusable element** on the board: Tab and the remote's arrow/OK keys do nothing. 48 dp targets: not applicable (no targets).
- **`cursor: none`** on the board, so a TV pointer does not sit in front of tokens where the browser honours it [Uncertain per TV].
- **Contrast ≥ 7 : 1** for all text (§2d). Status never by colour alone (§2e).
- **Motion:** none (state changes are instant; the pixel shift is a jump of ≤ 6 px every 10 min).

## 7. UX acceptance criteria (Playwright unless noted)
Test approach for the tester: Playwright routes the board's poll request (`page.route`) to return chosen rows, an error or no answer, and uses `page.clock` for interval and staleness timing. A real-stack test (seeded center) covers S2/S3 and S10 end to end. Viewports: 1920×1080 and 1280×720 unless stated. "Interval" = the TV poll interval the page uses (default 2000 ms).

- **UX-AC-1 Title and language.** Given `/tv/<slug>` for any slug, when the page loads, then `document.title` is exactly `Token board · Wellness Pass` and `<html lang="en">`; the title never contains the slug or the center name.
- **UX-AC-2 Header.** Given a good read, then the h1 "Token board", the text "Wellness Pass" and `tv-clock` matching `^\d{1,2}:\d{2}$` are visible, and h2 "Tea" is left of h2 "Shake" (bounding box x).
- **UX-AC-3 Starting state.** Given the poll request never answers, when the page has loaded and < 2 × interval has passed, then `tv-board` has `data-state="starting"`, `tv-panel-starting` shows "Starting the board…" and "Token numbers will show here in a moment.", `tv-connection` reads `Connecting…`, and there is no `tv-row-*`, no `tv-empty-*` element.
- **UX-AC-4 Status text + icon per state.** Given a read with one tea row in each of `queued`, `preparing`, `served`, then each `tv-row-tea-<token>` contains `tv-token` with the formatted token, `tv-status` with exactly `Waiting` / `Preparing` / the chosen served word (Option A: `Served`), and one `tv-status-icon` that is an `svg` with `aria-hidden="true"` and `data-icon` = `queued` / `preparing` / `served` (three different values). Same for shake rows.
- **UX-AC-5 Token format.** Given rows with `token_no` 7, 12, 999, 1000, then `tv-token` texts are `007`, `012`, `999`, `1000`.
- **UX-AC-6 Unknown state value (defensive).** Given a row with a `state` outside queued/preparing/served, then its row shows `Ask at the counter` with `data-icon="unknown"` and the page shows no error.
- **UX-AC-7 Empty queue.** Given a read with 0 rows, then `tv-empty-tea` and `tv-empty-shake` each read `No tokens waiting`, `tv-connection` reads `Live · updated HH:MM:SS`, and no overflow text is shown.
- **UX-AC-8 Unknown / inactive center = empty (no oracle).** Given the real stack, when `/tv/<unknown-slug>` and `/tv/<inactive-slug>` and `/tv/<active-slug-with-empty-queue>` are opened, then all three return HTTP 200 and their `tv-board` inner text is identical after replacing times (`\d{1,2}:\d{2}(:\d{2})?`) with a placeholder.
- **UX-AC-9 Overflow.** Given 9 tea rows (all open) and 6 shake rows, then exactly 6 `tv-row-tea-*` are shown (the first 6 returned), `tv-overflow-tea` reads `+3 more waiting`, and `tv-overflow-shake` is empty. Given 7 tea rows, the text is `+1 more waiting`.
- **UX-AC-10 Overflow ignores served.** Given 6 open tea rows and 2 served tea rows (Option A), then the 6 open rows are shown and `tv-overflow-tea` is empty (served rows are not "waiting").
- **UX-AC-11 Served linger row.** Given a read with a served shake row, then the row shows the served word and icon in lime `rgb(200, 223, 133)`; given the next read without it, the row is gone after that read. (If the owner picks A2/A3: the "Ready – please collect" row is the first row of its column even with 6 open rows; then 5 open rows show and the overflow counts the rest.)
- **UX-AC-12 Order as returned.** Given a read whose tea rows come in the order 010, 008, 009, then the tea column shows 010, 008, 009 (the board does not re-sort; Option A).
- **UX-AC-13 Reconnecting, not yet stale.** Given a good read at T and a failed read after it, when the clock is at T + 1.5 × interval, then the rows from T are still shown, `tv-board` `data-state="live"`, and `tv-connection` reads `Reconnecting… · last updated <T as HH:MM:SS>`.
- **UX-AC-14 Stale hides tokens.** Given a good read at T and every later read failing (error status, network abort, or no answer), when the clock passes T + 2 × interval + 1 ms, then `tv-board` has `data-state="stale"`, there are **0** `tv-row-*`, `tv-empty-*` and `tv-overflow-*` elements in the DOM, `tv-panel-stale` shows "Reconnecting…", "Token numbers will show again when the connection is back." and "Please ask at the counter.", and `tv-connection` reads `Reconnecting… · last updated <T>`. Checked within 2 × interval + 1 s of the cut (intent metric 3).
- **UX-AC-15 Back online.** Given the stale state, when the next read succeeds with rows R, then within one interval `tv-panel-stale` is gone, exactly rows R are shown (none of the pre-cut rows that R lacks), and `tv-connection` reads `Live · updated <new time>`.
- **UX-AC-16 Hidden tab.** Given a good read, when `visibilityState` becomes `hidden` for 5 × interval, then no poll request is made while hidden; when it becomes `visible`, then one poll request is made at once; while it is in flight the board shows the stale panel (last read older than 2 × interval), and on success the rows of that read.
- **UX-AC-17 Connection line always visible.** Given each of starting, live, reconnecting and stale, then `tv-connection` is visible inside the viewport and its text is one of the four copy strings (§4).
- **UX-AC-18 Contrast.** Given a good read with queued, preparing and served rows, then computed colours are: `tv-board` background `rgb(23, 59, 50)`; `tv-token` of waiting/preparing rows `rgb(246, 246, 239)` (10.96 : 1); served row token and status `rgb(200, 223, 133)` (8.13 : 1); `tv-panel-stale` text `rgb(23, 59, 50)` on `rgb(200, 223, 133)` (8.13 : 1). The test computes the WCAG ratio from the computed values and asserts ≥ 7 : 1 for every token, status, heading, connection and panel text.
- **UX-AC-19 Token size.** Given a good read at 1920×1080 and at 1280×720, then for every `tv-token`, computed `font-size` ÷ `window.innerHeight` ≥ 0.075 (design value 0.08), `font-weight` ≥ 700, and `font-variant-numeric` includes `tabular-nums`; status text `font-size` ÷ `innerHeight` ≥ 0.037.
- **UX-AC-20 No scrollbars at TV sizes.** Given the worst case (6 rows per column with 4-digit tokens, the longest served word of the chosen option, both overflow lines visible), at 1920×1080 and 1280×720, then `documentElement.scrollWidth ≤ clientWidth` and `scrollHeight ≤ clientHeight`, and every `tv-row-*`, `tv-overflow-*`, `tv-connection` and `tv-clock` bounding box lies inside the 5 % safe area (x ≥ 0.05·W − 1, right ≤ 0.95·W + 1, y ≥ 0.05·H − 1, bottom ≤ 0.95·H + 1; pixel shift off or at offset 0).
- **UX-AC-21 No personal data in the DOM.** Given a real-stack center with fixture members who have open orders, when the board shows their tokens, then `document.documentElement.outerHTML` contains no `+91`, no run of 10 digits starting 6–9, no UUID (`[0-9a-f]{8}-[0-9a-f]{4}-…`), no fixture member display name and no center name (the fixture center's `name`); and the visible text of `tv-board` matches only: the copy strings of §4, tokens `\d{3,4}`, and times.
- **UX-AC-22 No live region, nothing focusable.** Given a good read, then no element inside `tv-board` has `aria-live`, `role="status"`, `role="alert"` or `role="log"`; pressing Tab 3 times leaves `document.activeElement` = `body`; there is no `a`, `button`, `input` or `[tabindex]` inside `tv-board`.
- **UX-AC-23 Screen reader names.** Given a good read with tea token 12 waiting, then the tea column is a region/section with accessible name `Tea`, and `tv-row-tea-012` has the accessible text `Token 012 Waiting` (whitespace normalised; icon not included).
- **UX-AC-24 No motion.** Given a good read followed by a changed read, then `document.getAnimations().length === 0` and every `tv-row-*` has computed `transition-duration` `0s`.
- **UX-AC-25 Fallback without JS.** Given a browser context with JavaScript disabled, when `/tv/<slug>` loads, then `tv-fallback` shows `The live board can't run in this browser.`, `Please ask at the counter for your token.` and `Staff: open this page in a newer browser. See the TV set-up sheet.`, and there is no token digit text on the page.
- **UX-AC-26 Fallback when the board does not start.** Given JS enabled but the board's client script blocked (`page.route` aborts it), when 20 s pass, then `tv-fallback` is visible with the same text and there are no token rows. Given the script loads normally, then `tv-fallback` is not visible at any time after the board starts.
- **UX-AC-27 No tokens in server HTML.** Given an active center with open orders, when the raw HTTP response for `/tv/<slug>` is read (no JS), then it contains none of the open tokens' formatted numbers inside any `tv-row-*` element and no `tv-row-` test id at all.
- **UX-AC-28 Narrow width.** Given a 390×844 viewport and a good read, then Tea is above Shake (bounding box y), `scrollWidth ≤ clientWidth`, `tv-token` font-size ≥ 32 px, and UX-AC-21's privacy checks pass.
- **UX-AC-29 Pixel shift (if kept, Q3).** Given a good read, when the clock advances 10 min, then the safe-area content's offset changes to the next of (0,0) (6,0) (6,6) (0,6) px, and UX-AC-20's safe-area check still passes at every offset.
- **UX-AC-30 Real TV (manual, release gate).** Given the staging board on the pilot TV, then the owner records: board starts (not fallback), farthest readable distance for a 4-digit token and its status word, nothing cut by overscan, icons render as shapes, no scrollbar, no auto-standby within 4 h; evidence in `sdlc/releases/R1/`.

## 8. Test IDs (`data-testid`) the tester will need
| ID | Element | State(s) |
|---|---|---|
| `tv-board` | board root (`main` content); carries `data-state` = `starting` / `live` / `stale` / `fallback` | all |
| `tv-clock` | clock (existing) | all |
| `tv-column-tea`, `tv-column-shake` | column section | all but fallback |
| `tv-row-tea-<token>`, `tv-row-shake-<token>` | one row; `<token>` = formatted token, e.g. `tv-row-tea-012` | live, reconnecting |
| `tv-token` | digits inside a row | live, reconnecting |
| `tv-status` | status text inside a row | live, reconnecting |
| `tv-status-icon` | SVG icon inside a row; carries `data-icon` = `queued` / `preparing` / `served` / `unknown` | live, reconnecting |
| `tv-empty-tea`, `tv-empty-shake` | "No tokens waiting" | live (0 rows in that column) |
| `tv-overflow-tea`, `tv-overflow-shake` | overflow line (present, empty text when no overflow) | live, reconnecting |
| `tv-connection` | connection line | starting, live, reconnecting, stale |
| `tv-panel-starting` | starting panel | starting |
| `tv-panel-stale` | reconnecting panel | stale |
| `tv-fallback` | static fallback text | fallback / no JS |

`data-state` and `data-icon` are test hooks, not accessibility props.

## 9. Proposed ui-reference.md addition
(For the orchestrator or a later design commit; this file is not edited here.)

> ## TV board (from 06)
> - Background ink to the screen edge; all content inside a 5 % safe margin (overscan).
> - Sizes in `vh` with a `px` fallback (720p values): token digits 8vh bold tabular (≥ 7 : 1, cream 10.96 : 1 or lime 8.13 : 1 on ink), status 4vh, headings 5vh, connection line 2.8vh.
> - Status = word + inline-SVG icon (ring = Waiting, half circle = Preparing, filled circle with check = served word); never a font glyph, never colour alone.
> - No animation, no sound, no focusable element, no live region, no scrolling at TV sizes; `cursor: none`.
> - Freshness: connection line always visible ("Live · updated HH:MM:SS" / "Reconnecting… · last updated …"); after 2 × interval the tokens are removed and a lime "Reconnecting…" panel shows.
> - Unknown or inactive center renders as an empty board. No center name, no personal data.
> - Narrow screens (< 640 px): columns stack; vertical scroll allowed there only.

## 10. Conflicts for the owner
1. **Wording for `served` (O-6).** The order states have no "ready" state: staff go queued → preparing → served, and `served` is the last state the TV ever gets (a served tea becomes completed when the member taps "Done with tea" and leaves the board; a served row stays only for the 60 s linger). "Waiting" and "Preparing" are the same in every option.
   - **A — labels only:** Waiting · Preparing · **Served**. Members see their token go Waiting → Preparing → Served, then disappear. It says exactly what staff tapped, but nobody is told to come and collect.
   - **A2 — served row reads "Ready – please collect"** in both columns, and the word "Served" never appears. Members see Waiting → Preparing → "Ready – please collect" for about a minute. If staff hand the drink over at the moment they tap "Mark served", the member is already holding it while the TV still says "please collect".
   - **A3 — like A2 for tea, "Served" for shake.** This matches what the member app already shows (04: tea served = "Ready at the tea counter / Collect your tea"; shake served = "Served"), so phone and TV agree.
   - **Recommendation: A3**, because it repeats wording members already see in the app and uses both of the owner's phrases without a new state. Choose A if staff hand every drink directly to the member. Risk (A2/A3): "please collect" is wrong for a drink already handed over, but only for the linger (≤ 60 s). In A2/A3 the "collect" rows go to the top of the column so overflow never hides them.
   - **Option B** (a real "ready" state between preparing and served, set by staff) is out of 06's scope: it changes the 05 state machine, the staff app (one more tap), the member app and the DB. It would be a later feature.
2. **Token size vs rows per column.** 8vh digits, 6 rows per column (readable to ≈ 3.5 m on 43", ≈ 4.5 m on 55") or 10vh, 5 rows (≈ 4.4 m on 43", ≈ 5.6 m on 55"). **Recommend 8vh / 6 rows**, then confirm at the real-TV check (UX-AC-30) and switch to 10vh / 5 if the queue line is further away. Risk: distance figures are a rule of thumb [Uncertain].
3. **A mistyped address looks like an empty queue.** This follows the no-oracle rule (owner). Staff could leave the wrong board running and think the queue is empty. **Recommend accepting it** with the set-up sheet's check (step 5: the first check-in of the day must appear on the TV). Alternative: show the slug as typed in the footer. That is not an oracle (shown for any slug), but it puts near-center-name text on the board, which the intent left out. Risk: a wrong board until the first check-in.
4. **Automatic page reload (O-7, left open).** A board open for weeks may slow down or miss new deploys. Options: (a) no reload; (b) one reload a day at 04:00 IST, only right after a good read; (c) reload after a stale period ends. **Recommend (b).** Risk: if the server is down at the moment of the reload, the TV browser shows its own error page and does not recover by itself; (b) lowers this by reloading only after a good read at a quiet hour. With (a), staff reopen the page if it ever freezes.

## 11. Open questions
- **Q1 (architect) Old-engine build.** Tailwind v4 output uses `@layer`, which an old engine ignores entirely (an unstyled board), and Next.js 16's client bundle targets modern browsers. Proposal: the TV page uses plain CSS with `px` + `vh` fallbacks and the architect sets the browser floor. Also, `toLocaleTimeString(…, { timeZone: 'Asia/Kolkata' })` (clock and connection line) may throw on old engines; a fixed +05:30 fallback may be needed. [Likely]
- **Q2 (architect) `navigator.onLine`.** Old TV engines may misreport it. Proposal: on the TV, keep polling at the interval even when the browser says offline (a failed poll is cheap), so the board recovers by itself. Staleness is by the last good read either way.
- **Q3 (owner) Pixel shift (§5b).** Keep the 6 px shift every 10 min, or drop it? Recommend keep if the TV is OLED or unknown; it is cheap and invisible at distance.
- **Q4 (owner) TV model.** Needed before the plan gate (owner decision O-5); it settles Q1, the cursor and the auto-standby behaviour.
- **Q5 (owner) Set-up sheet.** Who writes and prints it (designer drafts the text at the release checklist, center admin keeps it at the TV)? The final web domain (D-47 open item) must be known first.
