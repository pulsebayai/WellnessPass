# 13 UX flows & screens: Check-in poster (designer draft, 21 Dec 2026)
Status: **draft** · Author: designer · Feature: 13-qr-poster (R1.1, batch R1.1-A)

Binding inputs: `intent.md` (approved 21 Dec 18:45 IST: nav item "Check-in poster" for center admins and platform admins (active center) + a "Download QR poster" button on the platform admin's center detail page; PNG + A5 print page, same output as `scripts/center-qr.ts`; hidden for inactive centers; no audit row; credit line "Tea + Shake Combo - 1 Credit"), architecture.md (D-25, D-27, D-30, D-47; "text + icon, never colour alone"), `sdlc/product/references/ui-reference.md`, `ux-08b.md` §0/§1 (nav and page conventions), and the code read at this worktree: `components/console/nav.ts` (8 items, "Credits · soon" last), `app/console/menu/page.tsx` and `app/console/queue/page.tsx` (h1 `tabIndex=-1`, no-center dashed card, `role="alert"` error card, `<title>` per page), `app/console/centers/[slug]/page.tsx` (platform admin only; `center.is_active` hides write controls, l.81), `lib/access.ts` (`activeCenter` is always an **active** center: platform admins get only `is_active = true` centers, center admins are admitted only at active centers), `scripts/center-qr.ts` (PNG 1024 px, ECC M, margin 4; A5 HTML with brand line, h1 name, QR image `alt="Check-in code for {name}"`, three steps, credit line, "Center code: {slug}"; tab title "{name} – Wellness Pass check-in").

Example data: fixture center **"E2E Center"** (`e2e-center`). No member data appears anywhere in this feature.

---

## 0. Cross-cutting rules (13)

1. **Words.** The page and nav item are **"Check-in poster"** (what it is for, from the member's side: they check in with it). The image is the **"check-in code"** (as the poster's own alt text says); "QR" appears only in the platform admin's button "Download QR poster" (owner wording) and in file names. The A5 HTML is the **"print page"**. The PNG is **"PNG"** (admins send it to printers and designers by that name).
2. **One source of truth.** Everything the admin downloads or prints is produced by the shared builder (intent O-2), so the console never re-creates poster text in its own markup. The preview shows the real PNG, not a mock-up of the poster (see §2a and owner question Q2).
3. **Explicit center (D-30).** The poster page is rendered for the server-side active center; URL params on `/console/poster` are ignored. Both actions name that center explicitly in their URL (center id). The route alone decides allowed / refused; a refusal looks the same for another center, an inactive center and an unknown id (no existence oracle).
4. **Read-only.** No write, no dialog, no confirmation, no toast, no audit row. Pressing an action twice is harmless.
5. **Status = text + icon.** Errors start with "!" (`aria-hidden`); no colour-only state.
6. **Print page is the script's file.** On success the print page is byte-identical to `scripts/center-qr.ts`'s `.html` for the same slug and name: no console header, no script, no Print button, no back link (CSP and AC "same poster"). All printing help lives on the console page (§2c).
7. **Focus and announcements** follow 02/03/07/08: h1 `tabIndex=-1`; errors `role="alert"`; nothing on this page polls or announces by itself.

---

## 1. Entry points

### 1a. Nav item (both roles) — binding
New last link, placed **after "Drinks menu" and before "Credits · soon"**, so every existing nav ordering assertion stays true and only the full-list constants in `lib/console-nav.test.ts` gain one label (intent O-7, approved).

| # | Label | Href | Roles | `needsCenter` |
|---|---|---|---|---|
| 1–7 | Centers, Staff, Members, Audit log, Queue, Settings, Drinks menu | unchanged | unchanged | unchanged |
| 8 | **Check-in poster** | `/console/poster` | platform admin, center admin | **"Create a center first"** |
| 9 | Credits · soon | — | — | — |

- Center admin sees: Staff, Members, Audit log, Queue, Drinks menu, **Check-in poster**, Credits · soon.
- Platform admin sees: Centers, Staff, Members, Audit log, Queue, Settings, Drinks menu, **Check-in poster**, Credits · soon.
- `aria-current="page"` on "Check-in poster" for `/console/poster` (existing prefix rule).
- Platform admin with no active center: the item shows disabled with "Create a center first" (existing `navFor` behaviour).

### 1b. Center detail page (platform admin) — binding
`/console/centers/<slug>`, **active centers only**: a new section between the details list (`<dl>`) and "Center admins". Hidden entirely (not disabled) for an inactive center, like "+ Add center admin" (intent O-4). Center admins never reach this page (unchanged).

### 1c. Other entries
Direct URL `/console/poster`. No link from the console home or the Queue page (no change to other pages).

---

## 2. Check-in poster page — `/console/poster`

| | |
|---|---|
| Purpose | Let a center admin or platform admin get the center's check-in code as a PNG and as a ready-to-print A5 poster, so the center can put up (or replace) the code members scan to check in. |
| Who | `center_admin` (their active center) and `platform_admin` (the active center; another center via the existing header center picker). Staff and members never reach the console (02 admission). |
| Reads | Nothing beyond console admission: center id, name and slug come from `access.activeCenter` (already under RLS). The preview image is the PNG from the poster route. |
| Writes | None. |
| Page title | **"Check-in poster · Wellness Pass"** |

### 2a. Layout (top to bottom = TAB / reading order), ≥ 768 px

1. h1 **"Check-in poster"** (`tabIndex=-1`).
2. Intro (14, muted on cream): **"Members scan this code with the Wellness Pass app to check in at {center}. Print it and put it up where members arrive."**
3. **Poster card** (paper, radius 24, border line, padding 24). Two columns at ≥ 768 px: preview left, actions right.
   - **Preview** (left): an `<img>` of the PNG, displayed 240 × 240 CSS px on a white square, `image-rendering: pixelated`, alt **"Check-in code for {center}"**. Under it, caption (12, muted): **"Code for {center} · Center code: {slug}"**. The image box keeps its 240 × 240 size before the image arrives (no layout shift).
   - **What the poster says** (right, top; 14 ink): **"The A5 poster shows the center name, this code, three steps to check in, “Tea + Shake Combo - 1 Credit” and the center code."**
   - **Actions** (right, under that line; stacked, each ≥ 48 px high, min width 200 px):
     1. **"Open print page"** — primary style (green fill, paper text), a link with `target="_blank" rel="noopener"`, visible suffix **"(opens in a new tab)"** inside the link text (14, on the second line of the button), so the accessible name is "Open print page (opens in a new tab)". Hint under it (12, muted), referenced by `aria-describedby`: **"A5 poster, ready to print."**
     2. **"Download PNG"** — secondary style (paper fill, green border and text), a link with the `download` attribute; the file is saved as **`{slug}.png`** (route sends `Content-Disposition: attachment; filename="{slug}.png"`). Hint (12, muted), `aria-describedby`: **"Image file {slug}.png (1024 × 1024 px), for sharing or your own design."**
   - Order rationale: printing is the main job; the PNG is for designers and messaging apps.
4. **"How to print"** section (h2, 20) — numbered list `<ol>` (16 ink):
   1. **"Select Open print page."**
   2. **"In the new tab, press Ctrl + P (Cmd + P on a Mac)."**
   3. **"Choose A5 paper and 100% scale, and turn off headers and footers."**
   4. **"Check that the print preview shows one page with the whole code, then print."**
   5. **"Put the poster up where members arrive, at eye level and out of direct glare. Scan it once with the app to check it works."**
5. **Note** (14, muted): **"The code never changes for {center}. If a poster is torn or faded, print a new one: old and new posters both work."** (D-47: slug and URL immutable.)
6. **Offline line** (only while offline; 14 muted, directly under the intro, once): **"Connect to the internet to download or print the poster."** The shell's lime "No connection" banner shows as well.

No polling, no refresh button: the code cannot change while the page is open.

### 2b. Below 768 px (narrow width; console "Menu" button already handles the nav)
- Poster card becomes one column: preview (centered, 200 × 200 CSS px at < 400 px width, 240 otherwise), caption, "What the poster says", then the two actions **full width**, stacked (Open print page first), each ≥ 48 px high.
- "How to print" and the note follow the card.
- At 320 CSS px wide and 200 % text zoom: no horizontal scroll; button text wraps; the "(opens in a new tab)" suffix wraps under the label, never truncated.

### 2c. The print page (new tab) — `/console/poster/print?center=<id>` (route name per spec)
- Opens in a **new tab**; the console tab keeps focus position (on the link) when the admin comes back.
- On success it is **exactly the script's HTML** for this center's slug and name (§0 6): `@page { size: A5 portrait; margin: 10mm }`, brand line "WELLNESS PASS", h1 {center}, the QR image as a data URL (80 mm), the three steps "1. Open the Wellness Pass app." / "2. Tap Check in." / "3. Scan this code.", the credit line **"Tea + Shake Combo - 1 Credit"**, "Center code: {slug}". Tab title **"{center} – Wellness Pass check-in"**. No DRAFT line (`QR_BASE_URL_FINAL` true).
- Printing is the **browser's own Print** (Ctrl/Cmd + P). No script on the page, no auto-print (a script would break the byte-identical rule and needs a CSP change).
- The page is plain HTML on white: it is also readable on screen and saveable as PDF from the print dialog ("Save as PDF") without any feature of ours.

### 2d. States

| State | When | What the admin sees |
|---|---|---|
| **Loading (page)** | Navigation to `/console/poster` | The console's existing navigation behaviour (server-rendered page; no page skeleton of our own). |
| **Loading (preview)** | Page shown, PNG not yet arrived | The 240 × 240 white box with a `line` border; the alt text is not shown as text; actions are already usable (they do not depend on the preview). |
| **Success** | Page rendered for an active center | §2a. |
| **Preview failed** | The `<img>` fails to load (network, refusal, 5xx) | The box is replaced by an alert card inside it (`role="alert"`): **"! We couldn't load the code preview."** + link **"Try again"** (reloads `/console/poster`). The two actions stay visible: each makes its own request. |
| **No active center** | Platform admin with no active center (`activeCenter === null`; a center admin is never admitted without one) | h1, then dashed card (paper, dashed line border, centered): **"No active centers yet. Create a center to get its check-in poster."** + link **"Go to Centers"** → `/console/centers`. No preview, no actions, no "How to print". Nav item disabled with "Create a center first". |
| **Platform admin, no center chosen** | Cookie missing or names a center that is no longer eligible | `resolveActiveCenter` falls back to the first active center (existing behaviour, and the header's existing stale-center notice when `staleCenter`). The intro and caption **always name the center** so the admin sees which poster this is; to change it they use the header center picker. No extra state on this page. |
| **Inactive center** | Never the active center (`activeCenter` lists active centers only). If the center is deactivated **while the page is open** | Actions and preview hit the route, which refuses (§2e). On the next load the center is gone from the picker and the page shows the next active center or "No active centers yet". On the center detail page an inactive center has **no** poster section (§3). |
| **No permission** | Staff or member, signed-out user | Never reach `/console/poster` (02 admission → sign-in / access-changed, unchanged). A center admin who edits the action URL to another center's id gets the refusal (§2e), identical to an unknown id. A center admin opening `/console/centers/<slug>` is redirected to `/console` (unchanged). |
| **Session ended** | Session revoked while the page is open | The page itself is not re-read; the print tab opens the existing sign-in page with "Your access changed. Please sign in again." (proxy redirect), and the PNG download or preview fails (§2e PNG line). |
| **Offline** | `navigator.onLine` false (client check, as 08-B) | Offline line (§2a 6); both actions `aria-disabled="true"`, `line` fill with ink text, stay focusable, do nothing when pressed, `aria-describedby` also points at the offline line. Back online: enabled again, no reload needed. |
| **Error (admission)** | Console admission read fails | The console layout's existing "couldn't load" page (A-30), unchanged. |

### 2e. Refusals from the poster routes (print and PNG)
Same answer for: another center, inactive center, unknown center id (no existence oracle; intent metric 3). A malformed id, a signed-in account that is not a console admin and a server error each get their own fixed sentence (spec API §3, R-400/R-401/R-503, same page shape). Signed-out or ended sessions never reach the routes: the console's sign-in redirect applies (architect rulings Q-T1/Q-T2, 21 Dec).
- **Print route** (opened in the new tab): a minimal plain page, no console chrome, no center name or slug: h1 **"This poster isn't available."** and one line **"Go back to the console, reload the Check-in poster page and try again."** with a link **"Open the console"** → `/console`. Tab title **"Poster not available · Wellness Pass"**.
- **PNG route** (download): no file is saved; the browser shows its own failed-download message (a `download` link cannot show our copy). The console page's preview uses the same route, so a refusal there also shows "! We couldn't load the code preview." Accepted limitation (see Q4).

---

## 3. Center detail page — poster section (platform admin)

Placement: `/console/centers/<slug>`, after the details list, before "Center admins"; **only when the center is active**.

1. h2 **"Check-in poster"** (18, semibold, as "Center admins").
2. Line (14): **"Members scan this code with the Wellness Pass app to check in at {center}."**
3. Actions in a row (wrap; stacked full width < 768 px), each ≥ 48 px high:
   - **"Download QR poster"** (owner wording; secondary style) → downloads the PNG `{slug}.png` for **this** center (center id of the page, not the active-center cookie, D-30). Hint (12, muted, `aria-describedby`): **"Image file {slug}.png."**
   - **"Open print page (opens in a new tab)"** (secondary style) → the A5 print page for this center. Hint: **"A5 poster. Print at 100% scale on A5 paper."**
4. No preview here (keeps the detail page short; the poster page has it).
5. Inactive center: the whole section is absent; the page keeps its existing "This center is inactive…" line and "Reactivate center" only.
6. If the center is deactivated in another tab after this page loaded: the actions get the refusal (§2e).

---

## 4. Copy table (exact)

| ID | Where | Text |
|---|---|---|
| C-1 | Nav label | Check-in poster |
| C-2 | Nav disabled hint (no active center) | Create a center first |
| C-3 | Page `<title>` | Check-in poster · Wellness Pass |
| C-4 | h1 | Check-in poster |
| C-5 | Intro | Members scan this code with the Wellness Pass app to check in at {center}. Print it and put it up where members arrive. |
| C-6 | Preview alt | Check-in code for {center} |
| C-7 | Preview caption | Code for {center} · Center code: {slug} |
| C-8 | What the poster says | The A5 poster shows the center name, this code, three steps to check in, “Tea + Shake Combo - 1 Credit” and the center code. |
| C-9 | Primary action | Open print page (opens in a new tab) |
| C-10 | Hint under C-9 | A5 poster, ready to print. |
| C-11 | Secondary action | Download PNG |
| C-12 | Hint under C-11 | Image file {slug}.png (1024 × 1024 px), for sharing or your own design. |
| C-13 | h2 | How to print |
| C-14 | Step 1 | Select Open print page. |
| C-15 | Step 2 | In the new tab, press Ctrl + P (Cmd + P on a Mac). |
| C-16 | Step 3 | Choose A5 paper and 100% scale, and turn off headers and footers. |
| C-17 | Step 4 | Check that the print preview shows one page with the whole code, then print. |
| C-18 | Step 5 | Put the poster up where members arrive, at eye level and out of direct glare. Scan it once with the app to check it works. |
| C-19 | Note | The code never changes for {center}. If a poster is torn or faded, print a new one: old and new posters both work. |
| C-20 | Offline line | Connect to the internet to download or print the poster. |
| C-21 | Preview error | ! We couldn't load the code preview. ("!" `aria-hidden`) |
| C-22 | Preview error link | Try again |
| C-23 | No active center | No active centers yet. Create a center to get its check-in poster. |
| C-24 | No active center link | Go to Centers |
| C-25 | Refusal page `<title>` | Poster not available · Wellness Pass |
| C-26 | Refusal page h1 | This poster isn't available. |
| C-27 | Refusal page line | Go back to the console, reload the Check-in poster page and try again. |
| C-28 | Refusal page link | Open the console |
| C-28a | Refusal 400 h1 · line (architect ruling Q-T2) | This poster link isn't valid. · Go back to the console and open the poster from the Check-in poster page. |
| C-28b | Refusal 401 h1 · line (architect ruling Q-T2) | This account can't open posters. · Sign in with a center admin account. |
| C-28c | Refusal 503 h1 · line (architect ruling Q-T2) | We couldn't make the poster. · Try again in a minute. |
| C-29 | Detail page h2 | Check-in poster |
| C-30 | Detail page line | Members scan this code with the Wellness Pass app to check in at {center}. |
| C-31 | Detail page PNG action | Download QR poster |
| C-32 | Hint under C-31 | Image file {slug}.png. |
| C-33 | Detail page print action | Open print page (opens in a new tab) |
| C-34 | Hint under C-33 | A5 poster. Print at 100% scale on A5 paper. |
| P-1 | Print page credit line (shared builder; replaces "Tea is free. Each shake uses 1 credit.") | Tea + Shake Combo - 1 Credit |
| P-2 | Print page, everything else | Unchanged from `scripts/center-qr.ts`: "WELLNESS PASS", {center}, "1. Open the Wellness Pass app.", "2. Tap Check in.", "3. Scan this code.", "Center code: {slug}", alt "Check-in code for {center}", title "{center} – Wellness Pass check-in" |

`{center}` = the center's name verbatim (HTML-escaped); `{slug}` = the center slug. P-1 must equal 09's final combo string character for character (ASCII hyphen-minus with spaces, as the owner wrote it); if 09's approved copy differs, 09's wins and this table follows.

---

## 5. Components

- **Reused:** console shell, nav config (`nav.ts`, one new entry), page pattern of `/console/menu` and `/console/queue` (h1, dashed no-center card, `role="alert"` error card, link class), `StatusBadge` not needed, existing button styles (primary/secondary from `Modal.tsx` classes), header center picker and stale-center notice.
- **New, feature-local (not shared):** `PosterActions` (the two links + hints + offline handling), used by both `/console/poster` and the center detail section, and a small client `PosterPreview` (image + error card). Proposed under `apps/web/components/console/`. They do **not** change any shared component; the only shared file touched for UX is `nav.ts` (parallel overlap with 09: none expected; 09 changes the TV/browser tab "Queue" copy, not the console nav — architect to re-confirm from both plans).

---

## 6. Accessibility acceptance criteria

**UX-AC-1 (keyboard path, poster page).** Given a center admin on `/console/poster` for "E2E Center", when they press Tab from the top of the main content, then focus moves in this order: "Open print page (opens in a new tab)" → "Download PNG" → (no other focusable element in the card) → any link in the error card if shown; every focused element shows the 2 px green focus ring (`focus-visible`), and Enter activates each link.

**UX-AC-2 (accessible names).** Given the poster page, when inspected with the accessibility tree (axe / Playwright `getByRole`), then there is a link named exactly "Open print page (opens in a new tab)" whose description is "A5 poster, ready to print.", and a link named exactly "Download PNG" whose description is "Image file e2e-center.png (1024 × 1024 px), for sharing or your own design."; the nav has a link named "Check-in poster" with `aria-current="page"`.

**UX-AC-3 (alt text).** Given the poster page and the print page for "E2E Center", when the QR image is inspected, then on both its `alt` is exactly "Check-in code for E2E Center", and no other image on either page lacks an `alt`.

**UX-AC-4 (focus on arrival).** Given an admin selects "Check-in poster" in the nav, when the page loads, then the h1 "Check-in poster" is the first heading, has `tabIndex=-1`, and there is exactly one h1 on the page; the page `<title>` is "Check-in poster · Wellness Pass".

**UX-AC-5 (new tab is announced).** Given a screen-reader user on "Open print page (opens in a new tab)", when the link is focused, then the words "opens in a new tab" are part of the spoken name (visible text, not only an icon or `title`), and the link has `target="_blank"` and `rel` containing `noopener`.

**UX-AC-6 (return focus).** Given the admin opened the print page in a new tab, when they close that tab and return to the console tab, then focus is still on "Open print page (opens in a new tab)" (no reload, no focus jump).

**UX-AC-7 (download file).** Given a center admin on the poster page, when they activate "Download PNG", then the browser saves a file named `e2e-center.png` (no navigation away from the console page), and jsQR decodes it to exactly `centerQrUrl('e2e-center')`.

**UX-AC-8 (print page = script).** Given the print page for "E2E Center", when its HTML is compared with the output of `node scripts/center-qr.ts --slug e2e-center --name "E2E Center"`, then the two are identical, the page contains "Tea + Shake Combo - 1 Credit", does not contain "free", has `lang="en"`, the title "E2E Center – Wellness Pass check-in", exactly one h1 "E2E Center", and no `<script>` element.

**UX-AC-9 (preview error announced).** Given the preview image request fails, when the error appears, then the text "We couldn't load the code preview." is in an element with `role="alert"`, starts with a visible "!" that is `aria-hidden`, the "Try again" link is reachable by Tab, and both actions remain enabled.

**UX-AC-10 (offline).** Given the poster page is open, when the browser goes offline, then "Connect to the internet to download or print the poster." is shown once under the intro, both actions have `aria-disabled="true"`, stay in the Tab order, show `line` fill with ink text (contrast ≥ 4.5:1) and do nothing when pressed; when the browser goes back online, both are enabled again without a reload.

**UX-AC-11 (no active center).** Given a platform admin with no active center, when they open `/console/poster`, then they see the h1, the text "No active centers yet. Create a center to get its check-in poster." and a link "Go to Centers", and no image, no "Open print page" and no "Download PNG"; the nav item "Check-in poster" is shown disabled with "Create a center first".

**UX-AC-12 (inactive center hidden).** Given a platform admin on the detail page of an inactive center, when the page renders, then there is no "Check-in poster" heading, no "Download QR poster" and no "Open print page" control; given an active center, then the section is present with "Download QR poster" and "Open print page (opens in a new tab)", and their URLs name that page's center id, not the active-center cookie.

**UX-AC-13 (refusal page, no oracle).** Given a center admin signed in at "E2E Center", when they open the print route with another center's id, an inactive center's id or an unknown id, then each time the tab shows the title "Poster not available · Wellness Pass", the h1 "This poster isn't available." and the link "Open the console", and the page contains no center name and no slug; the PNG route returns no image for the same three cases. (Signed-out requests are redirected to sign-in, spec AC-10.)

**UX-AC-14 (targets and contrast).** Given the poster page and the detail section at 1024 px and at 360 px wide, when the actions are measured, then each action is at least 48 CSS px high and at least 48 px wide; the primary action's text (paper on green) and the secondary action's text (green on paper) are ≥ 4.5:1; hint and caption text (muted on paper/cream) is ≥ 4.5:1.

**UX-AC-15 (narrow width and zoom).** Given a 320 CSS px wide viewport at 200 % text zoom, when the poster page is shown, then there is no horizontal scrolling, the preview, both actions (full width, "Open print page" first), "How to print" and the note are stacked in that order, and no label is truncated.

**UX-AC-16 (axe).** Given the poster page (success, no-center and preview-error states) and the refusal page, when axe runs (WCAG 2.1 A/AA rules), then it reports 0 violations.

**UX-AC-17 (manual, staging gate; real devices).** Given the owner on staging opens "Check-in poster" for the staging test center, when they print the print page on A5 at 100 % scale, then it prints on one page with the code at least 8 cm wide, and a real Android phone with the staging APK scans it and opens Confirm center for that center; the owner also checks the page with a keyboard only (UX-AC-1) and with a screen reader reading the two action names (UX-AC-2, UX-AC-5).

---

## 7. Open questions for the owner (designer recommendations)

Listed in the hand-off; recorded here for the spec gate.

- **Q1 Detail-page button meaning.** "Download QR poster" (owner wording) downloads the **PNG**, with "Open print page" next to it **(recommended)** · (b) "Download QR poster" opens the A5 print page and there is no PNG on the detail page · (c) rename to "Download PNG" to match the poster page.
- **Q2 Preview.** Show the real PNG only, plus one sentence listing what the poster says **(recommended: no drift, no mock-up)** · (b) a scaled live preview of the whole A5 page in an `<iframe>` (needs a CSP `frame-src 'self'` change and a second render).
- **Q3 Nav position.** After "Drinks menu", before "Credits · soon" **(recommended: keeps every existing order assertion)** · (b) right after "Queue".
- **Q4 Failed PNG download.** Accept the browser's own "Failed" message (the preview shows our error copy) **(recommended)** · (b) download through a small client script that shows our error text (more code and tests for a rare case).
- **Q5 Paper.** Instructions say A5 at 100 %. If the center only has an A4 printer: (a) keep A5 only and check on the real printer at the staging gate **(recommended)** · (b) add the line "On A4 paper, choose A5 in the printer settings or cut along the edge." after the owner's test print.
