# 08-A UX flows & screens (designer draft, 16 Dec 2026; to be merged into spec-08a.md by the orchestrator)

Binding inputs: intent.md (approved 16 Dec: O-1 (b), O-2 (b), O-3 (b), O-4, O-5, P-1..P-8), architecture.md (D-25, D-27, D-30, D-46, D-48, D-54, D-56, D-57, D-59, D-63, D-65; accessibility "text + icon, never colour alone"), `sdlc/product/references/ui-reference.md`, 07 spec.md UX §2 (audit page: layout, states, table-to-cards, focus after navigation, untrusted URL params) and spec-07b.md §B5/§B8 (guest tag, guest wording), and the console code at cd626da: `ConsoleShell.tsx`, `nav.ts`, `app/console/audit/page.tsx`, `AuditLogTable.tsx`, `CentersTable.tsx` (`CentersSection`), `centers-query.ts`, `StatusBadge.tsx`, `OfflineBanner.tsx`, `Toast`, `Modal`, `loading.tsx`, `lib/stale-notice.ts`, `lib/audit-copy.ts` (settings labels), `@wp/domain` `staffOrderStateLabel`, `console-admin` `platform.settings` and `admin_set_platform_settings` (M 20261210000002 l.22–100). The prototype v0.3 and the PRD docx were not re-read in this session; OPS-01 wording is taken from the intent [Likely complete].

The architect's API, read shapes and names win over any name here marked "proposed". Example data: "E2E Center" (fixture), tokens `012`, `015`.

---

## 0. Cross-cutting rules (08-A)

1. **Words.** "Queue" (nav and page), "Live queue" and "Daily counts" (the two tabs of the Queue page), "Tea counter", "Shake counter", "Guest" (walk-in, 07 word), "member visit", "guest visit", "credit given back" (refund or visit-linked adjustment, the 07 "Give back 1 credit" wording), "Settings". Staff state words come from `@wp/domain` `staffOrderStateLabel` ("○ In queue", "◐ Preparing", "‖ Waiting for tea", "● Served, drinking") so the console says what the staff phone says. Never "no-show" in UI copy (it judges the member); the end reason is "Ended at day close". Never "alert", "warning" or "limit reached" for the guest-rate numbers (P-7: numbers only).
2. **No personal data (principle 5, P-3, D-27).** The queue monitor and the daily counts show tokens, visit kind, states, times and counts only. No member name, no phone (not even masked), no actor name, no UUID in visible text or accessible names, no drink labels (not needed for counter load). This holds for both roles, so a platform admin never sees names that RLS would hide either.
3. **Explicit center (D-30).** Every read names the center the page was rendered for; the auto-refresh call carries that center, never the `wp_active_center` cookie alone. If the server's active center no longer matches it (switched in another tab), the page says so (§1e) instead of showing another center's queue under this heading. The settings write has no center (platform-wide).
4. **URL params are untrusted** (07 rule): `?day=` and `?show=` accept only their listed values; anything else falls back to the default silently and is never echoed.
5. **Status = text + icon, never colour alone.** Order states reuse the staff glyphs; the guest tag is "◇ Guest"; error lines start with "!" (`aria-hidden`); stale uses "!" and the word "Not updated".
6. **Number formats** (one source, proposed web-local `apps/web/lib/ops-format.ts`, never `packages/domain`, so the Android E2E fingerprint stays warm):
   | Kind | Rule | Examples |
   |---|---|---|
   | Count | integer, en-IN grouping; zero is "0", never "—" | `0`, `57`, `1,204` |
   | Token | `formatToken` (`@wp/domain`, 3 digits, 4 after 999); sr "token" + the formatted digits separated by single spaces: "token 0 1 5", "token 1 2 0 4" (markup §1b, A10 ruling 2) | `015`, `1204` |
   | Tokens used | "{highest} of 9,999" | `57 of 9,999` |
   | Waiting (monitor) | minutes, floor: < 1 min → "Under 1 min"; < 60 min → "{m} min"; else "{h} h {m} min" | `Under 1 min`, `4 min`, `1 h 5 min` |
   | Wait statistic (counts) | seconds, rounded to the nearest second: < 60 s → "{s} s"; < 60 min → "{m} min {s} s" (s omitted when 0: "4 min"); else "{h} h {m} min" | `45 s`, `4 min 5 s`, `1 h 12 min` |
   | Percentage | whole percent, half up, no space; > 0 and < 0.5 % → "<1%"; ≥ 99.5 % but part < whole → ">99%" (only part = whole shows "100%", §14 2); denominator 0 → "—" | `7%`, `<1%`, `>99%`, `100%`, `—` |
   | Hour bucket | center-local, 12-hour: same half of day "7–8 am", crossing noon "11 am – 12 pm", "12–1 pm" | `7–8 am` |
   | Clock time | en-IN, center timezone, 12-hour, hour without leading zero, minutes 2 digits, lowercase "am"/"pm" after one space: "10:42 am", "9:05 am"; the monitor status line adds seconds (2 digits): "10:42:15 am", "9:05:03 am" (seconds only there). Monitor "Updated / Last updated / Not updated since {time}" = the **client clock at the last good read** (`lastOkAt`), formatted in the center timezone, never the snapshot's server time (A10 ruling 1, §11) | `10:42 am`, `9:05:03 am` |
   | Date | "16 Dec 2026"; day picker "Mon 14 Dec" | |
   | Settings | seconds, "2 s"; linger 0 → "0 s (not shown)" in summaries | `2 s`, `60 s` |
   | No data | "—" only where a value cannot be computed (no served order for a wait). Markup (§13 6): `<span aria-hidden="true">—</span><span class="sr-only">no data</span>`, no `aria-label`. A percentage over 0 member visits is not shown as "—" but worded (§13 4) | |
7. **Focus and announcements** follow 02/03/07 console rules: headings that receive focus have `tabIndex=-1`; dialogs trap focus, Esc closes (not while busy), focus returns to the trigger; toasts are `role="status"` and never the only place an error appears; errors are `role="alert"`. Auto-refresh never moves focus and never announces routine updates (§1f).

---

## 1. Queue monitor — `/console/queue` ("Live queue" tab)

| | |
|---|---|
| Purpose | Let an admin see, from the desk, how long each counter's queue is and which token has waited longest, without walking to the counter or borrowing a staff phone (OPS-01). Read-only: staff act on their phones (D-56). |
| Who | `center_admin` (their active center) and `platform_admin` (the active center, any active center via the header picker). Staff and members never reach the console (02 admission). |
| Entry points | Console nav **"Queue"** (after "Audit log"; disabled "Queue · Create a center first" without an active center, P-5). Tab link **"Live queue"** on the Daily counts page. Direct URL. |
| Reads | Today's service day (center-local, `centers.timezone`) visits + embedded orders under the viewer's RLS (intent "Base tables, not `staff_queue`"), through a server function (cookies are httpOnly; one Vercel call per refresh, O-3). |
| Refresh | First read in the server render. Then every **30 s while the tab is visible**, plus **"Refresh now"**. Paused while hidden; one read on return. One read in flight. Stale after **60 s** (2 × 30 s) without a good read (O-3, D-57 pattern). |

### 1a. Layout (top to bottom = TAB / reading order)
1. **Tabs** (both Queue pages): `<nav aria-label="Queue views">` with two links, **"Live queue"** and **"Daily counts"**; the current one has `aria-current="page"`, mint fill, green text (the console nav style). They are links (each is its own URL), not an ARIA tablist. Each ≥ 48 px high.
2. h1 **"Queue"** (`tabIndex=-1`).
3. Intro (14, muted on cream): **"Open orders at {center} today, longest wait first. Staff move orders on their phones; nothing can be changed here."**
4. **Refresh row** (one line at ≥ 768 px, wraps below):
   - Status text (14, muted; **not** a live region): **"Updated {10:42:15 am} · refreshes every 30 seconds"**.
   - Button **"Refresh now"** (secondary, outline, ≥ 48 px high). Busy during a manual read only: **"Refreshing…"** (spinner hidden from AT; busy semantics per §12 1).
   - Announcer: a separate visually hidden `role="status"` element used only for the messages in §1f.
5. **Stale / failure line** (only when it applies; §1d): lime banner, ink text, under the refresh row.
6. **Counters**: two panels, **Tea counter** then **Shake counter**, side by side at ≥ 1024 px (equal width), stacked from 1023 px down. Each panel (paper card, radius 24, border line):
   - h2 **"Tea counter"** / **"Shake counter"**.
   - Count line (16, ink): **"{n} waiting · {q} in queue · {p} preparing"** where n = q + p. Zero: **"0 waiting"**.
   - Table (§1b) or the panel's empty card (§1c).
   - Context line (14, muted), only when non-zero (owner default UX-3 (a)): Tea **"Also {k} teas served, waiting for Tea done."** (`k = 1`: "Also 1 tea served, waiting for Tea done."); Shake **"Also {k} shakes locked until their tea is done."** (`k = 1`: "Also 1 shake locked until its tea is done."). These come from the same read and show where a queue is held up, without listing the rows.
7. Footer (12, muted): **"Times in {center timezone}. Tokens only: names and phone numbers are not shown here."**

### 1b. Counter table
`<table>` with `<caption class="sr-only">` **"Tea counter, open orders, longest wait first"** / **"Shake counter, open orders, longest wait first"**. Columns, `scope="col"`:

| Column | Content | Notes |
|---|---|---|
| **Token** (`th scope="row"` per row) | token in tabular figures, 20 semibold (`015`), sr text "token 0 1 5"; for a guest visit followed by the **Guest tag**. Exact markup (A10 ruling 2; content-based name, **no `aria-label`** on the `th`): `<th scope="row"><span aria-hidden="true">015</span><span class="sr-only">token 0 1 5</span>` + for a guest ` <GuestTag/>` = `<span …><span aria-hidden="true">◇</span> Guest</span>` `</th>`. Computed accessible name: member "token 0 1 5", guest "token 0 1 5 Guest" (whitespace only, no comma); visible text "015" / "015 ◇ Guest" | the tag is chosen by `visits.kind = 'guest'`, never inferred from a missing name (07-B rule) |
| **State** | glyph (`aria-hidden`) + staff label: "○ In queue" / "◐ Preparing" | from `staffOrderStateLabel(kind, state)`; plain text, no colour fill |
| **Waiting** | time since the order joined its queue (`orders.queued_at`; for a shake this is the unlock time), §0 6 "Waiting (monitor)" format, computed against the server time of the read | not a live ticker: values change only when the table refreshes, so a reader never sees numbers move between reads |

- **Rows:** open orders only = state `queued` or `preparing` of today's service day at this counter (tea or shake). Sorted by `queued_at` ascending (= longest wait first = the FIFO order staff see), ties by token. No row cap in the UI; the read pages above 1000 (intent).
- **Guest tag (web)** (new component, §6): outline chip, paper fill, 1 px green border, radius 999, padding 8 × 2, glyph **"◇"** (`aria-hidden`) + **"Guest"** (ink 12 semibold). Contrast ink on paper ≈ 11.6:1, green border on paper ≈ 7.6:1 [Likely: computed from the ui-reference hex values, as 07-B §B5.1]. Accessible name of the token cell: "token 0 1 5 Guest" (screen readers may pause between the two parts; tests match `/^token 0 1 5[,\s]*Guest$/`).
- No row is a link and nothing in a row is focusable (read-only), so TAB passes over the tables; screen-reader users read them with table navigation.
- No colour, bold or icon for "long" waits (P-7 spirit: no thresholds in R1).

### 1c. States
| State | Behaviour and exact copy |
|---|---|
| Loading (first render) | existing console route `loading.tsx` **"Loading…"** (`role="status"`, `aria-busy`) inside the shell |
| Success | §1a–§1b |
| Empty counter | in place of that panel's table, dashed card (paper, dashed line border, radius 24): Tea **"No tea orders waiting."** · Shake **"No shake orders waiting."** The count line still reads "0 waiting". |
| Both empty, no visits today | each panel shows its empty card; the intro stays. No extra page-level message (it would be read twice). |
| First read failed | no panels; card `role="alert"`: **"! We couldn't load the queue."** + link **"Try again"** (same URL, full reload). Refresh row hidden. |
| A later refresh failed | last good data stays; lime line (§1d) **"! Couldn't refresh. Trying again in 30 seconds."** (shown until the next good read); after 60 s without a good read the stale line replaces it |
| Stale (no good read for ≥ 60 s, any cause: errors, offline, sleep) | §1d |
| Offline | console shell banner "No connection" (existing); auto-refresh paused; **"Refresh now"** disabled (ui-reference disabled style) with the reason directly under it: **"Connect to the internet to refresh."**; the stale line appears once 60 s have passed since the last good read; on reconnect one read runs at once |
| Tab hidden | polling paused; on return one read at once (if the last good read is older than 60 s the stale line shows until it lands) |
| No active center (platform admin, no active centers) | nav item disabled "Queue · Create a center first"; by direct URL: no tabs, h1 "Queue", dashed card **"No active centers yet. Create a center to see its queue."** + link **"Go to Centers"** (`/console/centers`) |
| Center switched in the header (same tab) | page re-renders for the new center; polling restarts; no stale state carried over |
| Center changed elsewhere (another tab switched the active center; the refresh names a center that is no longer the active one) | polling stops; last data hidden; card `role="alert"`: **"The center changed in another tab. Reload to see the queue for {new center}."** + link **"Reload"**. (The nameless variant "…Reload the page." is dropped, A10 ruling 3: the refresh always names the active center; a mismatch answer without a name is handled as "A later refresh failed".) |
| Center no longer available (deactivated, or the viewer's role there removed) | polling stops; last data hidden; card `role="alert"`: **"This center's queue is no longer available to you. Reload the page."** + link **"Reload"**. The reload then lands on the existing paths: stale-center notice (A-4, `stale-notice.ts`) or `/console/access-changed`. Inactive centers are never shown in the monitor (the active center is always an active center, `access.ts` l.71–72). |
| Session ended (sign-out elsewhere, PIN reset) | the refresh answers unauthorized → the existing `/console/access-changed` path ("Your access changed. Please sign in again.") |
| Service day rolls over (center-local midnight) | the next read shows the new day: yesterday's still-open orders leave the monitor (queues show the current service day only, D-54); no message |
| Narrow 768–1023 px | panels stacked full width; tables keep 3 columns (fit at 768) |
| Narrow < 768 px | panels stacked; tables still fit at 360 px (3 short columns); refresh row wraps, "Refresh now" full width; tabs wrap |

### 1d. Stale line (exact)
Lime banner (ink text, ≥ 4.5:1), "!" glyph `aria-hidden`: **"! Not updated since {10:42 am}. These orders may have changed."** The tables stay visible but the refresh-row status text changes to **"Last updated {10:42:15 am}"** so nothing presents old data as current (D-57). Both times are the same instant, the client clock at the last good read (`lastOkAt`), in the center timezone (§0 6). When a good read lands, the line disappears and the status text returns to "Updated … · refreshes every 30 seconds".

### 1e. What the refresh call sends and expects (UX needs; architect names the API)
- Sends: the rendered center id (D-30). Gets: the server time of the read, the center name it read, today's open orders per counter (token, kind, guest flag, state, `queued_at`) and the two context counts. Or a definite refusal: center mismatch, center unavailable, unauthorized.
- One request in flight; a manual press while an automatic read is in flight sends no second request: it adopts the in-flight read as a manual one (§12 1).

### 1f. Live-region policy (no noisy announcements)
The hidden announcer (`role="status"`, polite) speaks **only**:
| Event | Announcement |
|---|---|
| "Refresh now" pressed and the read lands | **"Updated. Tea counter {n} waiting, shake counter {m} waiting."** |
| A refresh fails after the previous one succeeded (first failure only) | **"Couldn't refresh the queue."** |
| The page becomes stale | **"The queue is not up to date."** (once per stale period) |
| A good read after a failure or stale period | **"The queue is up to date again."** |
Automatic reads that succeed announce nothing; changed rows announce nothing; the status text and tables are not live regions. Focus never moves on an automatic read; after "Refresh now" focus stays on the button. Alert cards of §1c (center changed / unavailable) are `role="alert"` and receive no focus.

---

## 2. Daily counts — `/console/queue/counts` ("Daily counts" tab)

### 2a. Decision: its own page under the Queue nav item, not a section of the monitor
- **Different rhythm.** The monitor re-reads every 30 s. The counts are a whole-day read (all visits, orders and credit-backs) for a chosen day; re-reading them every 30 s would multiply the heaviest read (P-4 has not measured it yet) for numbers that change slowly, and a past day would be refreshed for nothing.
- **Quiet screen readers.** Counts tables inside an auto-refreshing page either change silently under the reader's cursor or need announcements; apart they are static.
- **One nav entry.** The intent's nav adds only "Queue" and "Settings" (P-5), so a separate nav item would contradict it. A sub-route keeps one entry: `ConsoleShell` marks "Queue" current for `/console/queue/...` already (`pathname.startsWith(href + '/')`, `ConsoleShell.tsx` l.31), so no shell change is needed.
- **Linkable days.** `?day=` gives each of the 7 days its own URL (shareable between admins of the same center).
- Rejected: (a) a section under the monitor (reasons above); (c) a third nav item "Daily counts" (conflicts with P-5). UX-1, owner default (16 Dec 11:47).

| | |
|---|---|
| Purpose | Basic daily numbers for one center and one service day: visits by kind and outcome, credits used and given back, guest drinks served without a credit, waits by hour, tokens used and guests per hour (OPS-01; product metrics "visits recorded digitally" and "peak wait"; D-65 control for unaccounted drinks). |
| Who | as §1 (center admin: active center; platform admin: active center). |
| Entry | tab **"Daily counts"** on the Queue page; direct URL `/console/queue/counts[?day=YYYY-MM-DD]`. |
| Range | today + the previous 6 service days of the center (O-2 (b)). `day` outside that window or malformed → today, silently. |
| Refresh | none automatic. Each page load reads once. A **"Refresh"** link (same URL) re-reads. Past days can still change (a credit given back the next morning, the 15-min job closing yesterday's open visits), so every day shows when it was counted. |

### 2b. Layout (TAB / reading order)
1. Tabs (§1a 1), "Daily counts" current.
2. h1 **"Daily counts"** (`tabIndex=-1`; receives focus after a day change on this page, as the audit h1 after filtering; arriving from another page or tab is a first load and does not move focus, §14 1).
3. Intro (14, muted): **"Visits, credits and waits at {center} for one service day. Service days follow {center}'s local date ({timezone})."**
4. **Day picker**: `<nav aria-label="Service day">`, 7 links in one row at ≥ 1024 px (wraps below): **"Today"**, **"Yesterday"**, then **"Mon 14 Dec"** … (6 days back). Current day: `aria-current="page"`, mint fill, green text; each ≥ 48 px high. Accessible names (exact, §13 3): "Today, 16 December 2026", "Yesterday, 15 December 2026", "Monday, 14 December 2026" … (`{Weekday}, {d} {Month} {yyyy}` for the 5 earlier days). Markup: visible text in `<span aria-hidden="true">`, full name in `<span class="sr-only">`, no `aria-label`.
5. **Day heading line** (h2): **"{Wednesday 16 December 2026}"** + muted **"Counted at {10:42 am}"** + link **"Refresh"**. For today, the muted part reads **"So far today · counted at {10:42 am}"**.
6. **Summary tiles** (one row of 4 at ≥ 1024 px, 2 × 2 at 768, stacked < 768; each a `<dl>` pair, paper card, number 28 semibold):
   - **"Visits"** → total (member + guest); sub (muted 14) **"{m} members · {g} guests"** (singular "1 member" / "1 guest", §13 5).
   - **"Credits used"** → member visits (each uses 1 credit, D-45); sub **"1 per member visit"**.
   - **"Credits given back"** → member visits of this day with a refund or a visit-linked adjustment; sub **"{x}% of member visits · {r} refunds · {a} adjustments"** (singular "1 refund" / "1 adjustment"); with 0 member visits (guests only) exactly **"No member visits · 0 refunds · 0 adjustments"** (§13 4).
   - **"Tokens used"** → **"{highest} of 9,999"**; sub **"Shared by members and guests"**.
7. **Section "Visits by outcome"** (h2) — table, caption sr-only **"Visits by outcome, {date}"**:

   | (row header) | All | Served | Cancelled by staff | Ended at day close | Still open |
   |---|---|---|---|---|---|
   | **Member visits** | m | … | … | … | … |
   | **Guest visits** | g | … | … | … | … |
   | **Total** (`<tfoot>`) | m+g | … | … | … | … |

   Definitions under the table (12, muted): **"Served: the shake was served. Ended at day close: still open when the service day ended; for members the credit stays used unless someone gives it back. Still open: in a queue now (today) or not yet closed (the day-close job runs every 15 minutes)."**
8. **Section "Guest drinks"** (h2): one sentence-sized `<dl>`: **"Teas served to guests"** {t} · **"Shakes served to guests"** {s}; note (12, muted) **"Guests use no credit. These are drinks served without a credit."** (served = order state served or completed).
9. **Section "Waits and visits by hour"** (h2) — table, caption sr-only **"Waits and visits by hour, {date}"**. Columns (`scope="col"`):

   | Hour (`th scope="row"`) | Visits | Guests | Teas served | Tea wait, median | Tea wait, 90th percentile | Shakes served | Shake wait, median | Shake wait, 90th percentile |
   |---|---|---|---|---|---|---|---|---|
   | 7–8 am | 9 | 1 | 9 | 3 min 10 s | 6 min 40 s | 8 | 2 min 5 s | 4 min |
   | … | | | | | | | | |
   | **Whole day** (`<tfoot>`) | | | | | | | | |

   - Rows: every hour from the first to the last hour that has a visit or a served order that day, empty hours in between included (zeros, waits "—"), so gaps are visible. One rule for every day, today included: the last row is the last hour with data, never the current hour.
   - **Visits = member + guest visits** (the same definition as the Visits tile and the busiest-hour line); **Guests = the guest subset of Visits**; the "Whole day" Visits cell equals the Visits tile (§13 2). Visits and Guests are bucketed by the visit's check-in / creation hour; each wait by the hour its order joined the queue (tea: check-in; shake: unlock), O-1 spans. Waits include guests (P-6).
   - A wait is counted only for an order that reached served (`served_at`); "—" when the hour has none. The served counts sit next to the waits so a p90 over 2 orders is visibly thin.
   - Line above the table (14): **"Busiest hour: {8–9 am} ({14} visits)."** ("(1 visit)" for one; ties → the earlier hour; omitted when the day has no visits).
   - Note under the table (12, muted): **"Wait = time from joining the queue to served. Tea joins at check-in; the shake joins when the tea is done. 90th percentile: 9 in 10 orders were served within this time. Teas served and Shakes served are counted in the hour the order joined its queue, the same hour as its wait."** (Column names stay short; the bucketing is stated in this footnote, planner check (g).)
   - Width (§13 7): the table always sits in a horizontally scrollable region (`role="region"`, `aria-label="Waits and visits by hour (scrolls sideways)"`, `tabIndex=0`, focus ring) with the Hour column sticky; the table has `min-width: 56rem` (896 px), so at an 800 px viewport it **must** overflow the region and scroll with arrow keys; at 1280 px it fits without overflow. Widths between are not specified. Cards are not used: this is a numeric matrix that readers compare across rows.
10. Footer (12, muted): **"Times in {timezone}. Counts only: no names or phone numbers. Adjustments not linked to a visit are in the Audit log."** ("Audit log" is a link to `/console/audit`.)

### 2c. States
| State | Behaviour and exact copy |
|---|---|
| Loading | `loading.tsx` "Loading…" |
| Success | §2b |
| No visits that day | day picker and h2 stay; tiles, tables and guest section replaced by one dashed card: today **"No visits at {center} yet today. Check-ins and guest visits appear here."**; past day **"No visits at {center} on {16 Dec 2026}."** (Tokens used is not shown either: 0 of 9,999 adds nothing.) |
| Read failed (any part: visits, orders or credit-backs) | no numbers at all (partial counts would mislead; the ledger is the truth); card `role="alert"`: **"! We couldn't load the counts."** + link **"Try again"** (same URL). Shown above the card, in this order (§13 1): tabs, h1 "Daily counts", intro, **day picker** (same links and names as success, `aria-current` on the requested day); no day heading line (h2, "Counted at", "Refresh") |
| Center timezone unreadable | same error card, but **no day picker** (its dates cannot be computed); tabs, h1 and intro stay (§13 1) |
| Invalid / out-of-window `?day=` | today, no message, no echo |
| No active center (platform admin) | as §1c "No active center" with h1 "Daily counts" and **"No active centers yet. Create a center to see its counts."** + **"Go to Centers"** |
| Center switched in the header | page re-renders for the new center, same `day` if still in its window, else today |
| Role removed / session ended | existing paths on the next load (`/console/access-changed`) |
| Offline | shell banner; the day links and "Refresh" are plain navigation and fail like any navigation (no extra state); no stale state because nothing auto-refreshes |
| Narrow | tiles 2 × 2 at 768–1023, stacked < 768; outcome table fits at 768 and scrolls (same region pattern) below; hourly table must overflow its region at 800 px and fits at 1280 px (§2b 9, §13 7) |

---

## 3. Settings — `/console/settings` (platform admin)

| | |
|---|---|
| Purpose | Let a platform admin change the three platform-wide polling values without raw calls (D-59 gave this UI to 08; P-1). |
| Who | `platform_admin` only. A center admin opening the URL is redirected to `/console` (the centers-page rule, `centers/page.tsx` l.8). No active center needed (the values are platform-wide). |
| Entry | nav **"Settings"** (platform admin only, after "Queue"); direct URL. |
| Reads | the three value columns of `platform_settings` under RLS (D-59). |
| Writes | `console-admin` `platform.settings` with all three values (ms, ms, s); idempotent, one audit row unless noop (M 20261210000002 l.66–96). |

### 3a. Layout (TAB order)
1. Eyebrow (as Centers) **"Network"**; h1 **"Settings"** (`tabIndex=-1`).
2. Intro (14, muted): **"These apply to every center. Staff phones and TV boards pick up a change within 10 minutes."**
3. Section h2 **"Refresh and display"**; form (`aria-labelledby` the h2):
   | Field | Label | Input | Help (12, muted, linked by `aria-describedby`) | Error |
   |---|---|---|---|---|
   | staff | **"Staff refresh"** | text, `inputMode="numeric"`, width 6 ch, visible suffix **"seconds"** | **"How often staff phones check for new orders. 1 to 30 seconds. Default 2. Current: {2} s."** | **"Enter a whole number from 1 to 30."** |
   | tv | **"TV refresh"** | same | **"How often TV boards check for changes. 1 to 30 seconds. Default 2. Current: {2} s."** | same |
   | linger | **"TV keeps served orders"** | same | **"How long a served order stays on the TV board. 0 to 600 seconds; 0 removes it as soon as it is served. Default 60. Current: {60} s."** | **"Enter a whole number from 0 to 600."** |
   Fields are prefilled with the current values (ms ÷ 1000 for the two intervals). "Current" stays in the help so it remains visible after editing. Labels are the audit log Details labels (`audit-copy.ts` l.154–158), owner default UX-5 (b), so the form and the audit log use the same words and no existing test changes.
4. **"Fix 1 field to continue."** / **"Fix {n} fields to continue."** (n ≥ 2; §10 5) (`role="alert"`, only after a failed check; 03 pattern) above the button.
5. Primary **"Review changes"**. Under it, only when nothing differs from the current values after a press: **"Nothing changed. Edit a value first."** (`role="status"`); no dialog opens.
6. Link line (14): **"Past changes are listed in the Audit log."** → `/console/audit?scope=platform&category=center` ("Centers and settings" category, Platform scope).

Client checks on "Review changes": each value is a whole number in its range (no decimals, no blank); focus goes to the first invalid field; nothing is sent.

### 3b. Confirm dialog (ui-reference "Dialog", `Modal`, 420 px)
- Title **"Save settings?"**; consequence line **"These apply to every center. Phones and TVs pick up the change within 10 minutes."**
- Summary box (mint/40, as the 07 check step), one row per **changed** value only: **"Staff refresh: 2 s → 3 s"**, **"TV refresh: 2 s → 5 s"**, **"TV keeps served orders: 60 s → 0 s (not shown)"**. Sr reads "from 2 seconds to 3 seconds".
- Buttons (TAB order): primary **"Save settings"** · **"Cancel"**. Initial focus on the title (`tabIndex=-1`) so the summary is read first. Busy: **"Saving…"**, Cancel disabled, Esc ignored, one request in flight.
- Idempotency (D-48, as 07 amended 13 Dec): one key per send attempt; the same key only after no answer; a new key after any definite answer or a changed value.

### 3c. Results and failures
| Case | Behaviour / copy |
|---|---|
| Saved | dialog closes; page re-reads (fields show the new current values in their help); toast **"Settings saved. Phones and TVs pick them up within 10 minutes."**; focus returns to "Review changes" (Modal default) |
| `settings_changed` (the stored values differ from the "from" values this page loaded: another admin saved in between; owner default D4) | nothing is written; dialog closes; the three fields and their "Current" help reload with the stored values (the admin's edits are replaced); an alert above "Review changes" (`role="alert"`, `tabIndex=-1`, receives focus): **"Another admin changed these settings. The current values are shown; review and save again."**; it stays until the next "Review changes" press. Next send uses a new key |
| `noop: true` (defensive only: with `settings_changed` a concurrent save normally refuses first; reached only if the stored values already equal the new ones) | dialog closes; toast **"No change: the settings already had these values."**; page re-reads |
| `invalid_value` (should not happen after client checks) | alert in the dialog: **"A value is outside its allowed range. Check the numbers and try again."** + Back to form on Cancel |
| `forbidden` (role removed while open) | existing **"You don't have permission to do this. Reload the page to see your current access."**; or the existing redirect to `/console/access-changed` |
| `rate_limited` / `idempotency_conflict` | existing 02 copies ("Too many changes in a short time. Wait a minute and try again." / "This form changed after it was sent. Close it and try again.") |
| No answer / network / 5xx | alert **"Something went wrong. Try again."**; pressing again re-sends the same key |
| Offline | shell banner; "Review changes" and "Save settings" disabled with **"Connect to the internet to save."** under the button |

Concurrency note: the send carries the "from" values loaded with the page; if the stored values no longer match, the save is refused with `settings_changed` (owner default D4) instead of silently overwriting another admin's change. The architect names the request shape.

### 3d. Page states
| State | Copy |
|---|---|
| Loading | "Loading…" |
| Read failed | no form; card `role="alert"` **"! We couldn't load the settings."** + **"Try again"** |
| Center admin | redirect to `/console` |
| Narrow | form fields stack (label above input already); dialog full width minus 16 px |

---

## 4. Centers list change — `/console/centers` (and the `/console` landing without an active center)

- **Default: active centers only** (P-2). Sorting unchanged within the list (by name).
- **Toggle** under the heading row, a link styled as a secondary control (≥ 48 px): **"Show inactive centers"** → `/console/centers?show=inactive`; when shown: **"Hide inactive centers"** → `/console/centers`. From the `/console` landing the link also goes to `/console/centers?show=inactive` (one URL for the toggle).
- **Result line** (14, muted, plain text, **no `role="status"`** and no live region, §13 8): default **"Showing {12} active centers."** (`1` → **"Showing 1 active center."**); with inactive **"Showing all {352} centers, active first."** (`1` → **"Showing 1 center."**). Not shown when the list is empty (the empty card replaces it).
- After a toggle navigation, focus goes to the h1 "Centers" (audit pattern), done on the client when `show` changes while the Centers page stays mounted, never on the first load; arriving from another page (nav "Centers", the `/console` landing link, a direct URL, reload) is a first load, whatever `show` was on an earlier visit (§14 1); the result line follows the h1 in reading order.
- `?show=` accepts only `inactive`; anything else = default, never echoed.
- Rows, Status badge ("● Active" / "○ Inactive", existing `StatusBadge`) and "Open" links are unchanged. Inactive center detail pages stay reachable by slug.
- **Empty states:** default view with no active center: **"No active centers. Create a center, or show inactive centers to reactivate one."** (the second clause links to the toggle URL); with inactive shown and no centers at all: existing **"No centers yet. Create the first center, then add its center admin."**
- Read error: existing **"! We couldn't load centers."** + "Try again" (retry keeps `?show`).
- After deactivating a center on its detail page, the default list no longer lists it; "Show inactive centers" lists it with "○ Inactive" (O-4 test change).

---

## 5. Navigation change (`nav.ts`)
Final order and roles:
| # | Label | Href | Roles | `needsCenter` |
|---|---|---|---|---|
| 1 | Centers | `/console/centers` | platform admin | — |
| 2 | Staff | `/console/staff` | both | "Create a center first" |
| 3 | Members | `/console/members` | both | "Create a center first" |
| 4 | Audit log | `/console/audit` | both | — |
| 5 | **Queue** | `/console/queue` | both | **"Create a center first"** |
| 6 | **Settings** | `/console/settings` | **platform admin** | — |
| 7 | Credits · soon | — | (soon) | — |
"Queue" and "Settings" leave the `soon` list; "Credits · soon" stays last (07 Q-5 (b)). `aria-current="page"` on Queue for both `/console/queue` and `/console/queue/counts` (existing `current()` prefix rule). A center admin never sees "Settings" (not even disabled).

---

## 6. New and changed components (parallel-overlap impact)
| Component | Where | New / changed | Notes / overlap |
|---|---|---|---|
| `QueueTabs` (two links, `aria-current`) | `apps/web/components/console/` | new | used by both Queue pages only |
| `QueueMonitor` (client: polling, visibility pause, stale timer, announcer, "Refresh now") | `apps/web/components/console/` | new | the only client poller in the console. Not generalised; a future poller copies it |
| `QueueCounterTable` | `apps/web/components/console/` | new | server-safe markup reused by the client component |
| `GuestTag` (web "◇ Guest" outline chip) | `apps/web/components/console/` | **new, proposed shared** | the web twin of 07-B's Android tag; kept under `console/`, not `ui/`, so no shared-UI overlap. Candidate for the audit log later; not changed there in 08 |
| `DailyCounts` sections (tiles, outcome table, guest drinks, hourly table, scroll region) and `DayPicker` | `apps/web/components/console/` | new | no filter row copied from the audit page (a 7-link picker is simpler than a GET form), as 07 spec l.992 expected |
| `SettingsForm` + confirm dialog | `apps/web/components/console/` | new | reuses `Modal`, `Toast`, the 03 field/alert helpers and `nextKey` (D-48 rule); not built on `ConfirmWithReasonDialog` (no reason) |
| `ops-format.ts` (durations, percentages, hour buckets) | `apps/web/lib/` | new | web-local; no `packages/**` change (Android fingerprint) |
| `CentersSection` / `CentersTable` | existing | changed: `showInactive` prop, toggle link, result line, new empty copy | `/console` landing uses it too |
| `nav.ts` | existing | changed: two links | 07's entries untouched |
| `staffOrderStateLabel`, `formatToken` (`@wp/domain`) | existing | **reused unchanged** (import only) | no domain change |
| `ConsoleShell`, `StatusBadge`, `OfflineBanner`, `loading.tsx`, `ui-reference` tokens | existing | unchanged | |

---

## 7. Copy deck (keys for the builder; web-local)
| Key | Copy |
|---|---|
| nav | Queue / Settings / Create a center first |
| queue.tabs | Queue views / Live queue / Daily counts |
| queue.page | Queue / Open orders at {center} today, longest wait first. Staff move orders on their phones; nothing can be changed here. / Times in {tz}. Tokens only: names and phone numbers are not shown here. |
| queue.refresh | Updated {time} · refreshes every 30 seconds / Last updated {time} / Refresh now / Refreshing… / Connect to the internet to refresh. |
| queue.panel | Tea counter / Shake counter / {n} waiting · {q} in queue · {p} preparing / Also {k} teas served, waiting for Tea done. / Also 1 tea served, waiting for Tea done. / Also {k} shakes locked until their tea is done. / Also 1 shake locked until its tea is done. / No tea orders waiting. / No shake orders waiting. |
| queue.table | Tea counter, open orders, longest wait first / Shake counter, open orders, longest wait first / Token / State / Waiting / Guest / token {digits} / Under 1 min / {m} min / {h} h {m} min |
| queue.states | We couldn't load the queue. / Try again / Couldn't refresh. Trying again in 30 seconds. / Not updated since {time}. These orders may have changed. / The center changed in another tab. Reload to see the queue for {center}. / This center's queue is no longer available to you. Reload the page. / Reload / No active centers yet. Create a center to see its queue. / Go to Centers |
| queue.announce | Updated. Tea counter {n} waiting, shake counter {m} waiting. / Couldn't refresh the queue. / The queue is not up to date. / The queue is up to date again. |
| counts.page | Daily counts / Visits, credits and waits at {center} for one service day. Service days follow {center}'s local date ({tz}). / Service day / Today / Yesterday / {Mon 14 Dec} / Today, {d Month yyyy} / Yesterday, {d Month yyyy} / {Weekday}, {d Month yyyy} / {Weekday d Month yyyy} / Counted at {time} / So far today · counted at {time} / Refresh |
| counts.tiles | Visits / {m} members · {g} guests / 1 member / 1 guest / Credits used / 1 per member visit / Credits given back / {x}% of member visits · {r} refunds · {a} adjustments / 1 refund / 1 adjustment / No member visits · 0 refunds · 0 adjustments / Tokens used / {n} of 9,999 / Shared by members and guests |
| counts.outcome | Visits by outcome / Visits by outcome, {date} / All / Served / Cancelled by staff / Ended at day close / Still open / Member visits / Guest visits / Total / Served: the shake was served. Ended at day close: still open when the service day ended; for members the credit stays used unless someone gives it back. Still open: in a queue now (today) or not yet closed (the day-close job runs every 15 minutes). |
| counts.guests | Guest drinks / Teas served to guests / Shakes served to guests / Guests use no credit. These are drinks served without a credit. |
| counts.hours | Waits and visits by hour / Waits and visits by hour, {date} / Waits and visits by hour (scrolls sideways) / Hour / Visits / Guests / Teas served / Tea wait, median / Tea wait, 90th percentile / Shakes served / Shake wait, median / Shake wait, 90th percentile / Whole day / Busiest hour: {hour} ({n} visits). / Busiest hour: {hour} (1 visit). / Wait = time from joining the queue to served. Tea joins at check-in; the shake joins when the tea is done. 90th percentile: 9 in 10 orders were served within this time. Teas served and Shakes served are counted in the hour the order joined its queue, the same hour as its wait. / — (visible, `aria-hidden`) + sr-only "no data" |
| counts.states | No visits at {center} yet today. Check-ins and guest visits appear here. / No visits at {center} on {date}. / We couldn't load the counts. / Try again / No active centers yet. Create a center to see its counts. / Times in {tz}. Counts only: no names or phone numbers. Adjustments not linked to a visit are in the Audit log. |
| settings | Network / Settings / These apply to every center. Staff phones and TV boards pick up a change within 10 minutes. / Refresh and display / Staff refresh / TV refresh / TV keeps served orders / seconds / How often staff phones check for new orders. 1 to 30 seconds. Default 2. Current: {v} s. / How often TV boards check for changes. 1 to 30 seconds. Default 2. Current: {v} s. / How long a served order stays on the TV board. 0 to 600 seconds; 0 removes it as soon as it is served. Default 60. Current: {v} s. / Enter a whole number from 1 to 30. / Enter a whole number from 0 to 600. / Fix 1 field to continue. / Fix {n} fields to continue. / Review changes / Nothing changed. Edit a value first. / Past changes are listed in the Audit log. |
| settings.dialog | Save settings? / These apply to every center. Phones and TVs pick up the change within 10 minutes. / {label}: {old} s → {new} s / 0 s (not shown) / Save settings / Saving… / Cancel / Settings saved. Phones and TVs pick them up within 10 minutes. / No change: the settings already had these values. / Another admin changed these settings. The current values are shown; review and save again. / A value is outside its allowed range. Check the numbers and try again. / Connect to the internet to save. / We couldn't load the settings. |
| centers | Show inactive centers / Hide inactive centers / Showing {n} active centers. / Showing 1 active center. / Showing all {n} centers, active first. / Showing 1 center. / No active centers. Create a center, or show inactive centers to reactivate one. |

Settings labels are the audit Details labels ("Staff refresh", "TV refresh", "TV keeps served orders", `audit-copy.ts` l.154–158), owner default UX-5 (b); `audit-copy.ts` is not changed.

---

## 8. UX acceptance criteria (♿ = accessibility). Fixtures: E2E Center and E2E Center B; member visits from the existing check-in path, guest visits from `queue-action` `guest` or the ephemeral-stack SQL helpers (intent "Tests"); settings writes on the ephemeral stack only, restored to 2000/2000/60, never in parallel with `audit-log.spec.ts` UX-AC-21.

**Navigation**
- **UX-AC-A1** Given a center admin, then the nav reads Staff, Members, Audit log, Queue, Credits · soon (no Settings); given a platform admin with an active center, then Centers, Staff, Members, Audit log, Queue, Settings, Credits · soon; given a platform admin with no active center, then "Queue · Create a center first" is disabled (`aria-disabled`) and "Settings" is an enabled link.
- **UX-AC-A2** Given `/console/queue/counts`, then the nav item "Queue" has `aria-current="page"`, and the tab "Daily counts" has `aria-current="page"` while "Live queue" does not.

**Queue monitor**
- **UX-AC-A3** Given open orders at E2E Center (tea `015` guest queued first, tea `012` member queued second, tea `013` preparing, shake `010` queued), when a center admin opens Queue, then the Tea counter table lists `015`, `012`, `013` in that order with states "○ In queue", "○ In queue", "◐ Preparing", `015` shows "◇ Guest" and no other row does, the count line reads "3 waiting · 2 in queue · 1 preparing", the Shake counter lists `010`, and no member name, phone, drink label or UUID appears in the page text, accessible names or RSC payload (07 UX-AC-15 regex set).
- **UX-AC-A4** Given a tea `served` and a shake `locked` today, then neither appears in a table, and the lines "Also 1 tea served, waiting for Tea done." and "Also 1 shake locked until its tea is done." show.
- **UX-AC-A5** (metric 4) Given the monitor open and visible, when staff advance `012` to Preparing, then within 31 s the row shows "◐ Preparing" without a page reload; when "Refresh now" is pressed, then the change shows after one read and the announcer says "Updated. Tea counter {n} waiting, shake counter {m} waiting."
- **UX-AC-A6** Given a center admin of E2E Center, then no token of E2E Center B appears; given a platform admin who switches the header center to E2E Center B, then the page shows B's orders and the intro names B.
- **UX-AC-A7** Given the refresh fails (double), then the last rows stay, "! Couldn't refresh. Trying again in 30 seconds." shows; given 60 s without a good read, then "! Not updated since {time}. These orders may have changed." shows and the status text reads "Last updated {time}"; when a read succeeds, then both lines disappear and the announcer says "The queue is up to date again."
- **UX-AC-A8** Given the tab hidden (Playwright `visibilitychange`), then no refresh request is sent while hidden; when visible again, then exactly one read is sent at once.
- **UX-AC-A9** Given offline, then "Refresh now" is disabled with "Connect to the internet to refresh." directly under it and no request is sent.
- **UX-AC-A10** Given the active center switched in another tab, when the next refresh runs, then the rows disappear and "The center changed in another tab. Reload to see the queue for {center}." with "Reload" shows; given E2E tmp center deactivated by a platform admin while another platform admin watches it, then "This center's queue is no longer available to you. Reload the page." shows.
- **UX-AC-A11** Given no open orders, then each panel shows its dashed card ("No tea orders waiting." / "No shake orders waiting.") and "0 waiting"; given the first read fails, then "! We couldn't load the queue." + "Try again" and no tables.
- **UX-AC-A12 ♿** Given the monitor with a screen reader, then each table has a caption ("Tea counter, open orders, longest wait first"), `scope="col"` headers Token/State/Waiting and a row header per token whose accessible name matches `/^token 0 1 5[,\s]*Guest$/` for guest `015` and is exactly "token 0 1 5" for a member token (no `aria-label`; §1b markup); the state glyph is `aria-hidden`; the status text "Updated … · refreshes every 30 seconds" is **not** in a live region; over 3 automatic refreshes that change rows, the announcer emits nothing and focus does not move (assert `document.activeElement` unchanged and the announcer text unchanged).
- **UX-AC-A13 ♿** Given keyboard only, then after the console nav and header controls TAB reaches "Live queue" → "Daily counts" → "Refresh now" → (no stops inside the tables) → footer; every focus stop shows the green focus ring; "Refresh now" and the tab links are ≥ 48 px high; after pressing "Refresh now" with Enter, focus stays on it.
- **UX-AC-A14 ♿** Given axe on `/console/queue` in success, empty, error and stale states, then 0 serious/critical violations; text contrast ≥ 4.5:1 (ink on lime, muted on cream 4.99:1, ink on paper); the guest tag border ≥ 3:1 against paper; state and guest are text + glyph, never colour alone.
- **UX-AC-A15** Given widths 1280, 1024, 768 and 360 px, then at ≥ 1024 the two panels sit side by side, below that they stack, and at 360 px there is no horizontal page scroll.

**Daily counts**
- **UX-AC-A16** (metric 3) Given a fixture day at E2E Center with member visits served, staff-cancelled, day-closed and still open, guest visits in each of those, one refund and one visit-linked adjustment, then every number in the tiles, the outcome table (rows Member/Guest/Total × All/Served/Cancelled by staff/Ended at day close/Still open) and "Guest drinks" equals the SQL count for that day; "Credits given back" reads 2, counts member visits only, and its sub reads "{x}% of member visits · 1 refund · 1 adjustment" (singular nouns for 1, §10 5).
- **UX-AC-A17** (metric 2) Given the same day, then for each hour row Tea/Shake wait median and 90th percentile equal the SQL check (spans per O-1, method per the architect), "—" shows where no order of that kind was served in the hour, and "Busiest hour: {hour} ({n} visits)." names the hour with most visits (earliest on a tie).
- **UX-AC-A18** Given the day picker, then it lists exactly Today, Yesterday and 5 earlier days in center-local dates, with accessible names "Today, {d Month yyyy}", "Yesterday, {d Month yyyy}" and "{Weekday}, {d Month yyyy}" (e.g. "Today, 16 December 2026", "Yesterday, 15 December 2026", "Monday, 14 December 2026"); choosing "Yesterday" loads `?day={date}` with `aria-current` on it and focus on the h1; given `?day=2020-01-01` or `?day=bogus`, then today shows with no error and the value is not echoed anywhere in the page.
- **UX-AC-A19** Given a day with no visits, then only the dashed card ("No visits at E2E Center yet today. Check-ins and guest visits appear here." / "No visits at E2E Center on {date}.") shows below the day heading; given any of the reads fails (double), then "! We couldn't load the counts." + "Try again" and no number is shown, the day picker (`nav` "Service day", 7 links, `aria-current` on the requested day) shows above the card and no "Counted at" line shows (§13 1).
- **UX-AC-A20** Given "Tokens used", then it reads "{highest token of the day} of 9,999" and counts guest and member tokens alike.
- **UX-AC-A21 ♿** Given the counts page, then the outcome and hourly tables have sr captions, column headers with `scope="col"`, row headers with `scope="row"` and totals in `<tfoot>`; "—" cells have the accessible text "no data" (sr-only span, "—" `aria-hidden`, no `aria-label`); the hourly table's scroll region is focusable and labelled "Waits and visits by hour (scrolls sideways)"; at an 800 px viewport the table overflows the region (`scrollWidth > clientWidth`) and ArrowRight with the region focused increases `scrollLeft`; at 1280 px it does not overflow; axe 0 serious/critical.
- **UX-AC-A22** Given a center admin of E2E Center, then no count includes E2E Center B's visits (RLS; intent metric 5).

**Settings**
- **UX-AC-A23** Given a center admin opening `/console/settings`, then they land on `/console`; given a platform admin, then three fields show the current values (2, 2, 60) with "Current: 2 s." / "Current: 60 s." in their help.
- **UX-AC-A24** Given values "0", "31" and "2.5", when "Review changes" is pressed, then nothing is sent, "Fix 3 fields to continue." shows, each field shows its range error, focus is on "Staff refresh", and each invalid field has `aria-invalid="true"` with the error in `aria-describedby`; given unchanged values, then "Nothing changed. Edit a value first." shows and no dialog opens.
- **UX-AC-A25** (metric 6, ephemeral only) Given staff 3, when "Review changes" → the dialog lists only "Staff refresh: 2 s → 3 s" → "Save settings", then exactly one request is sent (double click included), the toast "Settings saved. Phones and TVs pick them up within 10 minutes." shows, the help reads "Current: 3 s.", and exactly one `platform.settings_changed` audit row exists; when the same values are saved again via the API (form shows "Nothing changed"), then no new audit row. Teardown restores 2000/2000/60.
- **UX-AC-A26 ♿** Given the dialog with keyboard only, then focus starts on the title "Save settings?", TAB reaches "Save settings" → "Cancel", Esc closes (not while "Saving…"), focus stays trapped and returns to "Review changes" on close; every field has a visible label and the visible unit "seconds"; inputs are ≥ 48 px high; axe 0 serious/critical on the page and with the dialog open.
- **UX-AC-A27** Given offline, then "Review changes" is disabled with "Connect to the internet to save." under it; given a send with no answer, when "Save settings" is pressed again, then the same idempotency key is sent; after a definite answer, a new key.

**Centers list**
- **UX-AC-A28** Given active and inactive centers, when a platform admin opens Centers, then only active centers are listed with "Showing {n} active centers."; when "Show inactive centers" is followed, then the URL is `?show=inactive`, inactive centers are listed after the active ones with "○ Inactive", the line reads "Showing all {n} centers, active first.", the link reads "Hide inactive centers" and focus is on the h1 "Centers"; the result line has no `role="status"`; `?show=bogus` shows the default list without echo; with exactly one center listed the line reads "Showing 1 active center." (default) or "Showing 1 center." (inactive shown).
- **UX-AC-A29** Given a center just deactivated on its detail page, then the default list no longer lists it and "Show inactive centers" lists it with "○ Inactive"; its detail page still opens by slug.
- **UX-AC-A30** Given no active centers, then the default view (and the `/console` landing) shows "No active centers. Create a center, or show inactive centers to reactivate one." with the toggle link; the hosted default render lists only active centers (intent metric 7).

**Added 16 Dec (owner defaults, planner check)**
- **UX-AC-A31** (ephemeral only) Given a platform admin with Settings open showing 2/2/60, and the stored staff value changed to 4 s through the API after the page loaded, when they set staff to 3 and press "Review changes" → "Save settings", then nothing is written (no new `platform.settings_changed` audit row, stored staff stays 4 s), the dialog closes, the alert "Another admin changed these settings. The current values are shown; review and save again." shows and has focus, the staff field shows 4 with "Current: 4 s." in its help, and no "Settings saved" toast appears. Teardown restores 2000/2000/60.
- **UX-AC-A32** Given a past day whose visits fall in 7–8 am and 10–11 am only, then the hourly table has exactly the rows 7–8 am, 8–9 am, 9–10 am, 10–11 am (the middle two with zeros and "—" waits) plus "Whole day"; given today with the last visit at 9:20 am and the current time 11:40 am, then the last hour row is 9–10 am (no rows up to the current hour); the footnote "Teas served and Shakes served are counted in the hour the order joined its queue, the same hour as its wait." shows under the table.
- **UX-AC-A33** Given the "Guest drinks" section, then its note reads exactly "Guests use no credit. These are drinks served without a credit."

---

## 9. Owner decisions (resolved)
All five are **owner default (16 Dec 11:47)**: the owner's standing instruction "proceed with your recommendation as default" applies the recommendation below. Plan decision numbers in brackets.
- **UX-1 Where the daily counts live** [D1]. **(a) own sub-page `/console/queue/counts`** behind a "Daily counts" tab under the one "Queue" nav item. Rejected: (b) a section below the live monitor; (c) a third nav item. Reasons §2a. Owner default (16 Dec 11:47).
- **UX-2 Seconds precision in Settings** [D7]. **(a) whole seconds only** (1–30, 0–600); a stored value that is not a whole second (only possible through a past raw call) is shown exactly in "Current" and replaced on the next save, visible as old → new in the dialog. Rejected: (b) one decimal. Owner default (16 Dec 11:47).
- **UX-3 Context lines on the monitor** [D8]. **(a) show them**: "Also {k} teas served, waiting for Tea done." and "Also {k} shakes locked until their tea is done." (singular forms in §7). Rejected: (b) leave them out. Cut first if 08-A slips. Owner default (16 Dec 11:47).
- **UX-4 Credit-backs split** [D9]. **(a) "Credits given back" tile with "{r} refunds · {a} adjustments" and the % of member visits.** Rejected: (b) one number only. Owner default (16 Dec 11:47).
- **UX-5 Setting names** [D6]. **(b) the form uses the audit log labels "Staff refresh", "TV refresh", "TV keeps served orders"** (`audit-copy.ts` l.154–158, unchanged), so no existing test changes beyond O-4. Applied in §3a, §3b, §7 and UX-AC-A24/A25. Rejected: (a) new labels plus an `audit-copy.ts` change. Owner default (16 Dec 11:47).

Also applied as owner defaults (architect/plan items that shape UX copy): D4 settings refuse with `settings_changed` (§3c, UX-AC-A31); D5 nearest-rank percentile (§10 4).

## 10. Conflicts and notes for the intent / architect
1. **No conflict with P-5** if UX-1 (a): the counts page is a sub-route of "Queue". UX-1 (c) would conflict.
2. **Monitor rows exclude served teas and locked shakes** (they are not counter work). The intent says "open tea and shake orders per counter"; this draft defines open = `queued` + `preparing` (the TV board's open set) and reports the other two as context counts (UX-3). Architect to confirm the read carries the states.
3. **Refresh call needs a mismatch answer** (§1c "center changed elsewhere", "no longer available"): the server function must compare the named center with the viewer's current active center and eligibility and say which, not silently read the cookie's center (D-30). Architect names it.
4. **Hour buckets** (visit creation hour for Visits/Guests; order `queued_at` hour for waits) and the **percentile method** must match the SQL check in metric 2; method = nearest-rank (owner default D5, 16 Dec 11:47); the UX only formats it (whole seconds, §0 6).
5. **Pluralisation** (`1 refund`, `1 adjustment`, `1 tea`, `1 shake`, `1 active center`, `1 member`, `1 guest`) is required everywhere a count meets a noun.
6. **The RSC payload carries a center id for the monitor** (the client must name its center when polling, D-30). 07's AuditFilters kept center ids out of client props (spec ec54e2d #4); the architect decides whether the id may travel to the client or the refresh is a server action bound on the server. A UUID of a center is not personal data, but the 07 rule exists, so it is flagged.
7. **Settings stale "from" values:** resolved by D4: the save is refused with `settings_changed` when the stored values differ from those the page loaded (§3c); the architect defines how the "from" values travel.
8. **ui-reference additions proposed** (orchestrator/owner applies): (i) auto-refresh status pattern (status text not live; announcer only for manual refresh, failure, stale, recovery; stale = lime "! Not updated since {time}…"); (ii) web Guest tag "◇ Guest" outline chip; (iii) view tabs as links with `aria-current`, not a tablist; (iv) numeric tables scroll sideways in a labelled focusable region instead of turning into cards.

## 11. A10 rulings (designer, 16 Dec; tester questions on the Live queue tests)
1. **Refresh times = client clock at the last good read (`lastOkAt`)**, option (a), consistent with stale being measured on the client; formatted in the center timezone per §0 6: status "Updated 10:42:15 am · …" / "Last updated 10:42:15 am" (h:mm:ss am/pm, no leading zero on the hour), stale banner "Not updated since 10:42 am" (h:mm am/pm). The snapshot's `serverNow` is used only for the "Waiting" column (§1b), never for these lines.
2. **Token cell markup:** visible `<span aria-hidden="true">015</span>` + `<span class="sr-only">token 0 1 5</span>`, then for a guest the `GuestTag` (`<span aria-hidden="true">◇</span>` + text "Guest"); no `aria-label` on the `th`. Name: "token 0 1 5" (member), "token 0 1 5 Guest" (guest); the tester's regex `/^token 0 1 5[,\s]*Guest$/` is the contract.
3. **Nameless 409 copy dropped**, option (a): "The center changed in another tab. Reload the page." is removed from §1c and the copy deck; a center-mismatch answer always names the active center, and one without a name is treated as an ordinary failed refresh ("! Couldn't refresh. Trying again in 30 seconds."). No architect change needed.

## 12. A10 build rulings (designer, 16 Dec; builder A10 interpretations)
1. **"Refresh now" busy state: accepted, with one addition (code change).**
   - Automatic read: the button stays enabled, reads "Refresh now", no `disabled`, so a focused button never loses focus (UX-AC-A12). Accepted.
   - Manual read: "Refreshing…" and native `disabled`, with focus put back on the button if the browser dropped it (builder's version). Accepted as is: UX-AC-A13 tests that focus stays after Enter.
   - **Addition (required):** a press during an automatic read is not silently dropped. It adopts the in-flight read as a manual one: no second request; the label changes to "Refreshing…" with `aria-disabled="true"` (never `disabled`, so focus stays); when the read lands it announces "Updated. Tea counter {n} waiting, shake counter {m} waiting." (§1f) and focus stays on the button. A failed adopted read announces as in §1f. Reason: without this, a keyboard or screen-reader user who presses during an automatic read gets no feedback, and UX-AC-A5's announcement would depend on timing. Further presses while busy are ignored.
   - Offline stays native `disabled` with the reason line (UX-AC-A9).

## 13. W2b (A11–A12) rulings (designer, 16 Dec; tester questions on Daily counts and the Centers toggle)
1. **Day picker on the "couldn't load" card: yes.** When a counts read fails, the page shows tabs, h1 "Daily counts", intro, the day picker (same 7 links, names and `aria-current` on the requested day), then the alert card "! We couldn't load the counts." + "Try again". No day heading line (h2, "Counted at", "Refresh") and no numbers. Exception: when the center timezone is unreadable the picker cannot be built, so that card shows tabs, h1 and intro but no picker. This differs from the Live queue on purpose (§12 3 stays): a counts failure may be about one day, and choosing another day or tab is a real way out. **The planner adjusts A11** so the picker renders on the read-failure card. Applied in §2c and UX-AC-A19.
2. **Hourly "Visits" = members + guests**, and "Guests" is the guest subset of it. Same definition as the Visits tile and the busiest-hour line; the "Whole day" Visits cell equals the Visits tile. Applied in §2b 9.
3. **Picker accessible names (exact):** "Today, 16 December 2026", "Yesterday, 15 December 2026", then "{Weekday}, {d} {Month} {yyyy}" for the 5 earlier days (e.g. "Monday, 14 December 2026"). Full English weekday and month names, no leading zero on the day, a comma after the first word, single normal spaces. Markup: the visible text ("Today", "Yesterday", "Mon 14 Dec") goes in `<span aria-hidden="true">` and the full name in `<span class="sr-only">`, with no `aria-label` (as the token cell, §11 2). Applied in §2b 4, §7 and UX-AC-A18.
4. **Credit-backs sub line with 0 member visits** (guests only; a day with no visits at all shows the dashed card instead): exactly "No member visits · 0 refunds · 0 adjustments". There is no percentage and no "—". With ≥ 1 member visit and no credit-backs it reads "0% of member visits · 0 refunds · 0 adjustments". Applied in §0 6, §2b 6 and §7.
5. **Singular forms.** Centers: default "Showing 1 active center."; with inactive shown "Showing 1 center." (no "all", no "active first"). No result line when the list is empty. Daily counts: "1 member", "1 guest", "1 refund", "1 adjustment", "Busiest hour: {hour} (1 visit)."; zero stays plural ("0 members", "0 refunds"). Bare numbers have no noun to inflect ("1 of 9,999", outcome and hourly cells). Applied in §2b 6/9, §4, §7 and UX-AC-A28.
6. **"—" cells: sr-only span.** Markup: `<span aria-hidden="true">—</span><span class="sr-only">no data</span>`, no `aria-label` (`aria-label` on a `td` or a plain `span` is not reliably read). The cell's accessible text is "no data". Applied in §0 6, §7 and UX-AC-A21.
7. **800 px must overflow.** The hourly table is always inside its scroll region and has `min-width: 56rem` (896 px). At an 800 px viewport it overflows (`scrollWidth > clientWidth`) and ArrowRight on the focused region scrolls it. At 1280 px it fits with no overflow. Widths between are not specified and not tested. Applied in §2b 9, §2c and UX-AC-A21.
8. **Centers result line: `role="status"` dropped from the UX** (never present; no live region). After a toggle, the client moves focus to the h1 "Centers" when `show` changes while the page stays mounted, never on the first load (a first load includes any arrival from another page; exact rule §14 1). The result line follows the h1 in reading order, so it is read next. Applied in §4 and UX-AC-A28.
2. **Status time before hydration: accepted.** The server render and the first client render format the snapshot's `serverNow` so the markup matches; from mount the status line shows `lastOkAt` (§11 1). This is the only use of `serverNow` outside the "Waiting" column, and only until mount. The stale banner never uses `serverNow`.
3. **Tabs only on a successful first read: accepted.** The no-center card (§1c, already "no tabs") and the "We couldn't load the queue." card show no tabs; the console nav "Queue" item and direct URLs remain. The couldn't-load card offers only "Try again".

## 14. Reviewer rulings (designer, 16 Dec; early reviewer pass N-2, N-8, N-9)
1. **N-2 When `FocusHeadingOnChange` moves focus (exact rule).** Focus moves to the page h1 only when the watched param (`show` on Centers, `day` on Daily counts) changes **while that page's component instance stays mounted**, i.e. a click on the toggle link or a day link (or browser back/forward between two URLs of the same page, which is also a toggle or day change). Every arrival from another page is a **first load** and never moves focus: console nav links (e.g. Staff → "Centers"), the "Live queue" ↔ "Daily counts" tab links (two different pages), the `/console` landing's toggle link, a direct URL, a reload, back/forward from another page. Builder keying: the previous value lives in a `useRef` inside the helper instance, initialised to the value at mount (first render compares equal, so no move); nothing is kept at module level, in `sessionStorage` or in a context that outlives the page, so unmounting clears it. Header center switch re-rendering the same page with the same `day` is not a change (no move); if the switch clamps `day` to today on a still-mounted page, that is a day change and focus moves to the h1 (acceptable: the content was replaced). Tests: `?show=inactive` → nav Staff → nav Centers: focus not on the h1 (stays per normal navigation); `?day=T-1` → tab "Live queue" → tab "Daily counts": focus not on the h1; toggle and day-link cases unchanged (UX-AC-A18, A28). Applied in §2b 2, §4 and §13 8.
2. **N-8 Percentage near 100: cap.** When part < whole and half-up rounding would give 100, show **">99%"** (mirrors "<1%"; never claims "all" when one member visit had no credit back). Only part = whole shows "100%". Example: 199 of 200 → ">99%"; 200 of 200 → "100%". The sub line reads ">99% of member visits · …". Applied in §0 6.
3. **N-9 Settings error summary copy.** Exactly "Fix 1 field to continue." for one invalid field and "Fix {n} fields to continue." for n ≥ 2 (UX-AC-A24's "Fix 3 fields to continue." unchanged). "Fix {n} field(s)" no longer appears. Applied in §3a 4 and §7 `settings`.
