# UX: 14 Wellness Pass in the browser (Expo web)
Author: designer · Status: **draft, aligned with the approved spec (plan S2, 23 Dec)** · Date: 2026-12-23 · Intent: approved (owner 23 Dec, decisions block) · Copy rules: 09 (Tea + Shake Combo), 10 (ice), 11 (queue states) apply unchanged.
Scope tags: **[A]** = 14-A (web set-up + member flow), **[B]** = 14-B (staff flow, after 11-B). **NEW** = a new string (verbatim); every other string is reused as built.

## 0. Cross-cutting web rules [A]
1. **Same screens.** Web renders the Android screens (react-native-web). No tablet redesign (intent out of scope). Components reused as is: `SignInScreen`, `SetPinScreen`, `MemberWallet`, `ConfirmCenterScreen`, `OrderScreen`, `CheckInBlocked`, `VisitStatusScreen`, `OfflineBanner`, `ConnectionStatusLine`, `BottomSheet`, `NotFoundScreen`, staff screens per 11-B.
2. **Width.** One column, `max-width: 600px`, centred; cream fills the rest of the viewport. ≤ 600 px = full width (phone browsers look like the app). Bottom sheets and the counter tab bar stay inside the column. Targets keep ≥ 48 px (queue actions ≥ 56 px). Bottom bars add `env(safe-area-inset-bottom)` (iPhone/iPad home indicator).
3. **Keyboard and mouse.**
   - Focus ring on `:focus-visible` only: 2 px solid green `#245c48`, 2 px offset (so it shows on green buttons too; ≥ 3:1 on cream and paper).
   - Tab order = the TalkBack order already specified per screen (top to bottom). No positive `tabIndex`.
   - Buttons and links: Enter activates; buttons also Space. Sign-in and Set a new PIN: Enter in any field submits (same `ready` rule; disabled = no-op).
   - Choice groups (tea, temperature, shake, ice, My queue/All): `radiogroup`, arrow keys move and select, Tab leaves the group.
   - Counter tab bar [B]: `tablist`, Left/Right move, Enter/Space select.
   - Bottom sheets = dialogs: focus moves into the sheet title, trapped, Esc = the sheet's Cancel/Close, focus returns to the trigger.
   - Mouse: `cursor: pointer` on everything pressable; hover may darken a fill but never carries meaning.
4. **Refresh without pull-to-refresh.** A mouse cannot pull. On web each screen that has pull-to-refresh (wallet, visit status, Queue, Not served) shows a text button **"Refresh"** (NEW) in its status/header row, ≥ 48 px, accessible name = that screen's existing refresh label (e.g. "Refresh queue"). Touch browsers keep pull-to-refresh as well. Proposed shared component `WebRefreshButton` (web-only render; overlap: 11-B owns the Queue header, so 14-B places it there).
5. **Browser history.** Routes are real URLs; back/forward follow them, with these rules:
   - Sign-in, PIN change and sign-out use `replace`: back never returns to the sign-in form after signing in, and never shows a signed-in screen after sign-out (the route guard sends it to Sign in before anything renders; no flash of the old screen).
   - An accepted order `replace`s Order with the visit status, so back from the visit goes home, never to a filled Order form.
   - Back from Order = Confirm; back from Confirm = home.
   - A sheet open when back is pressed closes first (back = Cancel); the page stays.
6. **Reload.**
   - The session survives a reload (localStorage, owner O-3), so the same route reopens.
   - Order, Set a new PIN and open sheets keep their state in memory only. On reload, Order goes back to Confirm `/checkin/<slug>`, which re-reads; a pending PIN change goes back to Sign in (the temporary PIN is gone).
   - A reload during "Placing your order…" loses the answer. Confirm then finds the active visit and shows the visit status with its existing notice (04 §7d). There is no browser "leave page?" prompt.
7. **Tab hidden (D-57).** Queue, Not served and visit status stop polling while `document.visibilityState` is hidden, and read once on return. The status line shows the existing copy; no new state.
8. **Offline and stale.** Reuse the `OfflineBanner` "No connection" banner and the `ConnectionStatusLine` strings unchanged (`Live · updated {time}`, `Reconnecting… · last updated {time}`, `Couldn't update. Last updated {time}.` + "Try again", offline `Last updated {time}`).
9. **Page titles** (NEW, `document.title`, never a name, phone, token or balance):

   | Screen | Title |
   |---|---|
   | Sign in / Set a new PIN | "Sign in · Wellness Pass" |
   | Home (wallet or staff home) | "Wellness Pass" |
   | Confirm / Order / `/scan` on web (§3) | "Check in · Wellness Pass" |
   | Visit status | "Your visit · Wellness Pass" |
   | Queue [B] | "Queue · Wellness Pass" |
   | Not served [B] | "Not served · Wellness Pass" |
   | Not found | "Not found · Wellness Pass" |
10. **D-51 on the web.** Every route is a link anyone can send. Params stay ids, flags or numbers checked against the screen's own read. Unknown routes and `/_sitemap` show the fixed `NotFoundScreen`, which never renders the URL.
11. **No personal data in the browser chrome.** No name, phone, token or balance in URLs, titles or history entries.

## 1. Member web entry: `/c/<slug>` → web check-in [A]
Purpose: a member scans the poster with the phone camera and reaches Confirm in the browser (intent O-4 (b), metric 3 < 60 s).

**`/c/<slug>` (console project, static, reads nothing, D-47).** It cannot know whether the member is signed in or the centre is active, so it has **one state**. Copy, verbatim (OD-4, owner 23 Dec 12:40: keep both sentences, add the link):

| Element | Copy |
|---|---|
| h1 | "Wellness Pass" (kept) |
| Text | "To check in, open the Wellness Pass app and tap Check in." (kept, word for word) |
| Text (muted) | "Scanning this code with your phone camera doesn’t check you in." (kept, word for word, typographic apostrophe as built) |
| Link (below the two sentences; button style, full width, 52 px) | **"Check in in your browser"** (NEW) → `https://<web-app origin>/checkin/<slug>` (the slug in the path only, already format-checked; invalid slug → 404, as today) |

No existing test changes (OD-4).

**Web app `/checkin/<slug>`:** what the member sees in each state.

| State | What the member sees |
|---|---|
| Not signed in | Sign in, with the info line **"Sign in to check in."** (NEW, polite, mint, `SignInScreen` `info`). After sign-in (and a forced PIN change, if any), `replace` to `/checkin/<slug>`. Only a format-valid slug is carried; anything else goes home. |
| Signed in | Confirm unchanged ("CHECK IN AT", centre name, "Continue"), then Order, then the visit status. |
| Centre inactive | Its membership is hidden from the member (D-40), so Confirm shows the existing blocked screen "You're not a member at this center" / "Ask the center admin here to add you, or scan the code at your own center." If the centre is deactivated between Confirm and the order, the server's existing `center_inactive` blocked copy shows ("Check-in is turned off at this center right now. Please ask at the counter."). |
| Offline | The `OfflineBanner` and Confirm's existing offline state; "Continue" is disabled. It reads again on reconnect (as built). If the page itself cannot load offline, the browser's own error shows; no service worker (out of scope). |
| Loading / error / paused / 0 credits / active visit | Unchanged (04 §4, §7). |

**No camera on web** (see §5): "Scan again" and "Not this center? Scan again" are **hidden** on web. The blocked screens keep "Back to home" as the only (primary) button; body copy unchanged.

## 2. Sign-in, Sign out and idle sign-out on web [A]
- **Sign-in and PIN change:** `SignInScreen` / `SetPinScreen` unchanged. Lockout and limits reuse `errorCopy('invalid' | 'locked' | 'rate_limited', {surface:'sign_in'})` verbatim; no new copy. Web inputs:
  - Phone: `type="text"` (react-native-web's output for `inputMode: 'numeric'`; F-3), `inputmode="numeric"`, `autocomplete="off"` (no list of earlier phones on a shared tablet).
  - PIN and new PIN: `type="password"`, `inputmode="numeric"`, `autocomplete="new-password"` (spec §6.6, P-6: the value browsers respect best for "do not fill a saved password"). If a browser offers a generated password, the digits-only filter and the 6-digit limit reject it.
  - A browser that still offers to save or fill a PIN is a staff-training item: tap "Never".
- **Sign out (visible):** the existing "Sign out" stays in the wallet header, the staff centre chooser and the loading screen. **[B]** On web the Queue header also shows "Sign out" (≥ 48 px), not only inside "More", because tablets are shared.
  - Sign-out is local (`scope: 'local'`) and needs no confirmation. It `replace`s to Sign in with the phone field empty.
  - Other open tabs of the app follow any session change at once and show their signed-out state: Sign in on `/` (a tab on `/visit` goes to `/` too), and Sign in in place on `/checkin/<slug>` (spec §5, ruling R31). No new copy.
  - After a visible Sign out (or the idle dialog's own "Sign out") in one tab, the other tabs show Sign in with **no** info line, never "Your access changed" (ruling R32; follows designer S10 ruling (2), owner default (standing instruction 22 Dec 23:09)).
  - On `/checkin/<slug>`, Sign in in place shows exactly one info line, **"Sign in to check in."**, after every kind of sign-out, the idle one included. If both lines apply (idle sign-out while on `/checkin/<slug>`), "Sign in to check in." wins and the idle line is not shown there. The idle line **"You were signed out after 30 minutes without activity."** still shows on `/`, including after `/visit` returns there. Confirmed by the designer (S15 ruling, 24 Dec; see §9). Not new copy.
- **Idle sign-out (staff, owner O-3):** applies to an account whose home is staff mode (staff/center_admin role). Members on their own phones are not signed out on idle (see §9 Q-1).
  - Idle = no pointer, key or touch input in any open tab of the app for **30 min**. Polling is not activity. The clock is wall time, so it also runs while a tab is hidden.
  - At **28 min**, a dialog (`BottomSheet` as dialog, focus on its title, announced once):
    - Title **"Still there?"** (NEW)
    - Body **"For safety on shared devices, you'll be signed out in {m:ss}."** (NEW; the countdown is visual and is not re-announced each second)
    - Primary **"Stay signed in"** (NEW; the title takes focus on open, and Tab reaches "Stay signed in" first)
    - Secondary "Sign out" (reused). Choosing it signs out like the visible Sign out (§2): local sign-out, then Sign in with **no** info line (not the idle line).
    - Esc = Stay signed in.
  - At 30 min, or on return to a tab past 30 min: local sign-out, then Sign in with the info line **"You were signed out after 30 minutes without activity."** (NEW, polite, not an error).
  - An in-flight queue action finishes first; the sign-out follows its answer.

## 3. Browser-specific states [A]
| State | Trigger (detection: architect) | Screen (static, no data, `NotFoundScreen` layout) |
|---|---|---|
| Unsupported browser | The app has not started 20 s after the page finished loading, or a required browser feature is missing (spec AC-14, C-2). JavaScript off → the `<noscript>` line. | h1 **"This browser can't run Wellness Pass"** (NEW) · body **"Open this page in Chrome on Android, Safari on iPhone or iPad (iOS 17 or later), or Chrome or Edge on a computer."** (NEW). `<noscript>`: **"Turn on JavaScript to use Wellness Pass."** (NEW). The copy is fixed text: h1 and body inside `/wp-watchdog.js`, the `<noscript>` line inside `index.html` (no inline script). |
| Storage blocked | localStorage throws or is unavailable (blocked site data). Safari Private Browsing that works but forgets on close is **not** blocked: it simply signs out when the tab closes. | h1 **"This browser is blocking site storage"** (NEW) · body **"Wellness Pass needs site storage to keep you signed in. Allow site data for this site or leave private browsing, then reload."** (NEW) · button **"Reload"** (NEW, primary). Sign-in is not offered. |
| Tab hidden | `visibilitychange` | No UI change; polling paused (§0.7) |
| Offline / stale | as built | Reused (§0.8) |
| Not found | unknown route, `/_sitemap` | Existing `NotFoundScreen` + "Back to home" |
| `/scan` on web (C-1) | any visit to `/scan` in the browser (old link, history, typed); renders no param | Static screen (`scan.web.tsx`, `NotFoundScreen` layout, no data): h1 **"No camera in the browser"** (NEW) · body **"Scan the QR code at your center's counter with your phone's camera app."** (NEW) · primary button "Back to home" (reused, `replace('/')`). Page title "Check in · Wellness Pass" (reused from §0.9, same as Confirm / Order). |

## 4. Staff flow on a tablet [B] (short; 14-B re-checks after 11-B merges)
- 11-B screens unchanged in content and tap counts (intent metric 1).
- Column 600 px centred, in portrait and in landscape.
- Counter tab bar fixed to the viewport bottom, inside the column.
- In landscape (≈ 1024 × 650 visible), the header, status line, filter, heading and tab bar together take ≤ 50 % of the height; the list scrolls between them.
- Header buttons: "Add guest", "Change", "Refresh", "Sign out", "More". They wrap to a second row before they shrink below 48 px.
- Reason picker and guest sheet: the sheet scrolls above the on-screen keyboard; the submit button is reachable without closing the keyboard.
- No keyboard shortcuts for queue actions in R1.1. Tab, Enter and Space only.
- No vibration on web: the existing visual and announced confirmations are the only feedback (intent out of scope).
- **Laptop restatement (OD-5: the counter device is a laptop). Draft, designer review pending.** Copied word for word from the ruled numbers in `plan-14B.md` R21 and R18; adds nothing.
  - Viewport 1366 × 768 CSS px at 100 % zoom. The header, the second header row (Refresh, Sign out), the status line, the filter, the list heading and the tab bar together take ≤ 384 px (50 % of the height). The list scrolls between them.
  - The 600 px column is centred. The counter tab bar sits inside the column at the bottom of the viewport.
  - Refresh and Sign out sit in a second header row on web only (R21), so the existing header does not wrap.
  - No screen wake lock (R18). The laptop's power plan is a set-up step: display and sleep off while plugged in.

## 5. What the web app does not have
- **No in-app scanner.** On web the wallet's "Check in" button is replaced by a paper card with the "i" chip and the text **"To check in, scan the QR code at your center's counter with your phone camera."** (NEW, not a button). `/scan` shows the static no-camera screen (§3, C-1), not the not-found screen.
- **No `wellnesspass://` links** (they are Android-only). The `/c/<slug>` https link (§1) is the web entry.
- No install / Add to Home Screen prompt, no offline mode, no push (intent out of scope).

## 6. Accessibility ACs (Given/When/Then; ♿; run on desktop Chrome + Edge, Android Chrome + TalkBack, iPad/iPhone Safari + VoiceOver)
- **UX-AC-W1 ♿ Keyboard sign-in.**
  - Given Sign in on desktop Chrome.
  - When the user presses Tab from the page start, types the phone, Tab, types the PIN and presses Enter.
  - Then focus visits Phone number → PIN → Sign in in that order, each with a visible 2 px green ring, and the sign-in submits.
  - A wrong PIN shows the error with "!", announced once, and after the error shows, focus returns to the PIN field (the screen refocuses it on web; F-3), with a visible ring, so the user can retype the PIN without pressing Tab from the page start.
- **UX-AC-W2 ♿ Keyboard check-in.**
  - Given a signed-in fixture pool member at `/checkin/e2e-center`.
  - When they use only Tab, arrow keys, Enter and Space.
  - Then they reach Continue, pick tea, temperature and shake (and ice at `e2e-center-ice`) with the arrow keys, and place the order.
  - No keyboard trap anywhere; every focused element is fully visible (not hidden under the tab bar or a sheet).
- **UX-AC-W3 ♿ Sheets are dialogs.**
  - Given any bottom sheet (cancel, guest, idle warning) opened from the keyboard.
  - When it opens.
  - Then focus is on its title, Tab cycles inside it, and Esc closes it (idle: Stay signed in) with focus returned to the trigger.
- **UX-AC-W4 ♿ Labels.**
  - Given any web screen scanned with axe (Playwright).
  - Then there are 0 serious or critical violations.
  - Every input, button and link has an accessible name equal to its visible text or the existing `accessibilityLabel`.
  - Decorative glyphs (●, !, i) are hidden: a screen reader never announces them, and the text beside them carries the meaning (S11 ruling). The page has one h1 and its §0.9 title.
- **UX-AC-W5 ♿ Contrast.**
  - Given the ui-reference tokens.
  - Then text is ≥ 4.5:1, and the focus ring and input borders that convey state are ≥ 3:1 against their background.
  - The disabled style keeps ink on `line` (no opacity fade on web either).
- **UX-AC-W6 ♿ Reflow.**
  - Given a viewport 320 CSS px wide (e.g. a 640 px window at 200 % zoom, WCAG 1.4.10), and iPhone Safari at the largest Dynamic Type the page honours.
  - Then Sign in, wallet, Confirm, Order, visit status and Queue [B] need no horizontal scrolling and truncate no text.
  - Targets stay ≥ 48 px, and the tab bar labels wrap (11 §2b).
- **UX-AC-W7 ♿ VoiceOver Safari.**
  - Given iPad Safari with VoiceOver.
  - When the member swipes through the wallet and Confirm.
  - Then the order matches the TalkBack order, and the status (Ready, Collect!!) is read as text.
  - The "No connection" banner is announced once when it appears; the idle countdown is not repeated.
- **UX-AC-W8 ♿ TalkBack Chrome.**
  - Given Android Chrome with TalkBack.
  - When staff run one token Waiting → Preparing → Ready → Served [B], or the member checks in [A].
  - Then each action is announced as on the APK (same text, focus or announce, never both) with the same tap count.
- **UX-AC-W9 Back/forward and reload.**
  - Given a placed order.
  - When the user presses back.
  - Then the home screen shows (not Order); forward does not resubmit.
  - Given sign-out, when the user presses back, then Sign in shows with no flash of the previous screen.
  - Given the wallet, when the user reloads, then the user is still signed in on the wallet.
- **UX-AC-W10 Idle sign-out.**
  - Given a staff account idle for 28 min (fake clock).
  - Then "Still there?" shows with focus on it.
  - "Stay signed in" resets the timer. At 30 min the user is signed out, with "You were signed out after 30 minutes without activity."
  - A member account is never shown the dialog.
- **UX-AC-W11 `/c` link.**
  - Given `/c/e2e-center` on the console origin.
  - Then the page shows "Check in in your browser" linking to `<web-app>/checkin/e2e-center` and makes no network read.
  - Signed out → Sign in with "Sign in to check in." → after sign-in, Confirm for E2E Center.
- **UX-AC-W12 Storage blocked / unsupported.**
  - Given localStorage that throws.
  - Then the storage screen shows with "Reload" focused, and no sign-in form.
  - Given JavaScript off, then the `<noscript>` line shows.
- **UX-AC-W13 No camera on web.**
  - Given the wallet on web.
  - Then no "Check in" button and no "Scan again" exist, and the §5 hint card shows.
  - `/scan` shows the static no-camera screen ("No camera in the browser") with Back to home (not the not-found screen).

## 7. Testability IDs (new; builder adds per the tester's list)
| ID | Element | Screen |
|---|---|---|
| `c-checkin-link` | "Check in in your browser" link | `/c/<slug>` (apps/web) |
| `signin-info` | info line (also used by idle and check-in notices) | Sign in |
| `web-checkin-hint` | §5 hint card | Wallet (web) |
| `web-refresh-button` | "Refresh" | wallet, visit, Queue, Not served (web) |
| `idle-warning` / `idle-stay-button` / `idle-signout-button` | dialog, Stay signed in, Sign out | any staff screen |
| `storage-blocked` / `storage-reload-button` | screen, Reload | storage blocked |
| `unsupported-browser` | static fallback root | unsupported |
| `queue-signout-button` [B] | header Sign out | Queue (web) |
| `scan-web` | screen root of the static no-camera screen (plan S2 (h): kept only if the tester lists it in S6) | `/scan` (web) |

Existing IDs reused: `phone-input`, `pin-input`, `signin-button`, `signout-button`.

## 8. New shared components / ui-reference additions (proposed; orchestrator applies)
- **Components:**
  - `WebRefreshButton` (§0.4).
  - `IdleSignOut` provider + dialog (§2).
  - `BrowserGate` (storage/unsupported screens, §3).
  - Web-only renders; no change to the Android output (`mobile-native-unchanged`).
- **ui-reference additions:**
  - Web focus ring (§0.3).
  - Web column 600 px (§0.2).
  - Page-title rule (§0.9).
  - Idle sign-out pattern.

## 9. Owner questions (decided)
- **Q-1 Idle sign-out scope: decided (OD-2, owner 23 Dec 12:40).** 30 min for accounts with a `staff`, `center_admin` or `platform_admin` role; no idle sign-out for member-only accounts. §2 applies it.
- **Q-2 `/c/<slug>` copy: decided (OD-4, owner 23 Dec 12:40).** Keep both current sentences word for word and add the link "Check in in your browser"; no test change. §1 applies it.
- **Designer F-3 ruling (designer, 23 Dec; owner default (standing instruction 22 Dec 23:09)).** Raised by the tester in S9.
  - (1) Phone field: accept `type="text"` + `inputmode="numeric"`. Phones and tablets show the same numeric keypad. The counter device is a laptop (OD-5), where `type` changes nothing. `autocomplete="off"` is unchanged. §2 is restated. No test asserts `type`.
  - (2) Wrong PIN: the blur on Enter stays (the S6 `webSubmitProps` = `{ onSubmitEditing }` is unchanged). Instead, the sign-in screen moves focus back to the PIN field after it shows the wrong-PIN error. This is web only; the Android behaviour is unchanged. The error is still announced once through the live region, and the focus move adds no second announcement of the error text. The same rule applies to `invalid`, `locked` and `rate_limited` on Sign in. The PIN value is kept or cleared as the screen does today. W1 is restated.
  - Rejected: keeping the blur with focus on the page body. A keyboard user would have to Tab from the page start on every retry at the counter.
  - No copy change.
- **Designer S10 ruling, idle dialog (designer, 24 Dec; owner default (standing instruction 22 Dec 23:09)).** Raised by the tester in S10 (red run 51412087386).
  - (1) Default focus: the dialog title "Still there?" takes focus on open, as spec T6, UX-AC-W3 and UX-AC-W10 say; Tab reaches "Stay signed in" first. §2 no longer says "Stay signed in" has default focus. Reason: the dialog opens without a user action, so a screen reader must hear the title first; Esc and one Tab still reach Stay signed in quickly. No accessibility reason found against it.
  - (2) The dialog's own "Sign out": Sign in shows **no** info line (the user chose to sign out, same as the visible Sign out). The idle line "You were signed out after 30 minutes without activity." shows only after the automatic sign-out at 30 min. Never "Your access changed".
  - No copy change.
- **Designer S11 ruling (designer, 24 Dec; owner default (standing instruction 22 Dec 23:09)).** Raised by the tester in S11 (F-4, F-3).
  - (F-4) Reflow width: W6 means a viewport **320 CSS px** wide, e.g. a 640 px window at 200 % zoom (WCAG 1.4.10 reading, the same as the Android "320 dp / 200 %" checks). It does not mean a 320 px window at 200 % (160 CSS px). W6 is restated. The tests' 320 CSS px reading stands. Not found and every other screen are judged at 320 CSS px.
  - (F-3) Decorative glyphs on web (StatusBadge "●", OfflineBanner "!", notice "i"): the UX intent is that a screen reader never announces them on any platform, web included; the text beside each glyph carries the meaning, so nothing is lost. W4 is restated with this intent only. The architect rules how web hides them (react-native-web ignores `accessibilityElementsHidden`); the visible glyphs stay.
  - No copy change.
- **S15 rulings R31/R32 in §2 (architect 24 Dec; owner default (standing instruction 22 Dec 23:09)).** Reviewer S15 I-1/N-3. Other tabs and routes show their signed-out state after any sign-out; no line in other tabs after a user-chosen sign-out (covered by designer S10 ruling (2)). The `/checkin/<slug>` line after an idle sign-out is decided below.
- **Designer S15 ruling, `/checkin` line after an idle sign-out (designer, 24 Dec; owner default (standing instruction 22 Dec 23:09)).** Raised by the architect (R31 flag).
  - Decision: `/checkin/<slug>` Sign in in place shows **"Sign in to check in."** after an idle sign-out, as after any other sign-out. One info line only. If both lines apply, "Sign in to check in." wins. The idle line "You were signed out after 30 minutes without activity." stays on `/` (S10 ruling (2) unchanged there).
  - Who can see this case: only accounts with a staff, center_admin or platform_admin role are idle-signed-out (Q-1, OD-2), so only staff or admins who opened their Member view's check-in on a shared tablet, or a tab left on `/checkin/<slug>`, reach it. On a shared tablet, the next person at the page is most likely someone else who came to check in. For them the purpose line is the useful one; the idle line would describe someone else's session. A staff member who comes back to the tablet still gets the right next step (sign in), and nothing they need is lost.
  - Rejected: the idle line on `/checkin` (it hides what the page is for from the next user, and it needs a second line or a reason read on that route); showing both lines (two polite announcements one after the other, a cluttered Sign in at 320 CSS px).
  - No copy change. Matches spec T6 R31 case (f) and the architect's `[slug].tsx` plan, so nothing changes there.

## Handoff
Read: intent (approved), ui-reference, mobile SignIn/Confirm/CheckInBlocked/OfflineBanner/ConnectionStatusLine, `/c/[slug]`, 11 ux.md §2. Produced: this ux.md (draft). State: UX for 14-A complete; 14-B section is a delta to re-check after 11-B. Assumptions: centre-inactive on web = D-40 hidden membership [Certain]; `/c` cannot see the web app's session (separate origin, O-1 (a)) [Likely]; idle scope staff-only [Uncertain, Q-1]. Next: architect references §0–§5 in spec.md; tester takes §6–§7.
S2 alignment (designer, 23 Dec): §1 `/c` keeps both sentences + link (OD-4); §2 autocomplete phone `off`, PINs `new-password` (§6.6, P-6); §3 unsupported trigger per AC-14/C-2, copy fixed in `/wp-watchdog.js` and `index.html`; §3 new `/scan` on web row with NEW copy (C-1), removed from Not found; §0.9 title row; §5 and W13 updated; §9 Q-1/Q-2 decided (OD-2, OD-4); §7 `scan-web` conditional on the tester's S6 list. Only ux.md changed.
