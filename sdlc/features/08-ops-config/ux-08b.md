# 08-B UX flows & screens: Drinks menu (designer draft, 16 Dec 2026; merged into spec-08b.md, names reconciled to the spec by the architect, owner 16 Dec; owner decisions on §9 are in spec-08b.md "Decisions (owner 16 Dec)")

Binding inputs: intent.md O-5 (approved 16 Dec: center admins (own center) and platform admins add, rename, reorder, deactivate/reactivate all three `menu_item_kind`s; audited; never delete; labels 1–40 chars), architecture.md (D-22, D-25, D-30, D-41, D-46 "order labels snapshotted; history stable when 08 edits menus", D-48, D-51, D-56, D-64; "text + icon, never colour alone"), `sdlc/product/references/ui-reference.md`, `ux-08a.md` (§0 conventions, §3 Settings form/dialog/`settings_changed`, §10 copy rules, §13/§14 rulings), and the code read at this worktree: `ConsoleShell.tsx` (the "Menu" button on narrow widths, l.39–47), `nav.ts`, `lib/console-nav.test.ts` (08-A A13 pins the full label lists, l.128–129), `Modal.tsx` (`nextKey`, button classes), `SettingsForm.tsx`, `AdjustCreditsDialog.tsx`, `StatusBadge.tsx`, `stale-notice.ts`, `audit-copy.ts`, `AuditFilters.tsx` (fixed category list), `console_audit_events` category expression (M 20261215000002 l.502–503), `menu_items` (M 20261206000001 l.15–29: `code` slug 1–40 unique per center+kind, `label` 1–40 trimmed, no control chars, no `+91…` phone, `sort_order` 0–999, `is_active`; only label/sort_order/is_active may change, l.87–94), `member_check_in` menu checks (M 20261206000002 l.156–173: every chosen item must be active; "Surprise me" picks a random active flavor; otherwise `menu_item_unavailable`), mobile `lib/menu.ts` (reads active items ordered by `kind, sort_order`), `OrderScreen.tsx` / `GuestVisitSheet.tsx` (a kind with 0 active items means the order cannot be placed; a 1-item kind is preselected). The prototype v0.3 has no menu admin screen [Likely: OPS-02 is a "Should" with no prototype screen; not re-opened this session].

The architect's action names, request/response shapes and error codes won over every name the draft marked "(proposed)"; those names are now the spec's (spec-08b DB12). Example data: "E2E Center" (fixture), the placeholder menu (Ginger, Lemon, Peach · Hot, Cold · Vanilla, Chocolate, Strawberry; `scripts/menu-default.ts`).

---

## 0. Cross-cutting rules (08-B)

1. **Words.** The page and nav item are **"Drinks menu"** (not "Menu": the console already has a "Menu" button that opens the nav on narrow screens, `ConsoleShell.tsx` l.46, and two controls with one name would confuse screen-reader and Playwright users). Groups: **"Tea flavors"**, **"Tea temperatures"**, **"Shakes"**; singular "tea flavor", "tea temperature", "shake". US spelling "flavor", as the Android app already says ("We pick a flavor for you", `OrderScreen.tsx` l.336). An entry is an **"item"**; its text is its **"name"** (the DB `label`). State words are the console's center words: **"Deactivate" / "Reactivate"**, badge **"● Active" / "○ Inactive"** (existing `StatusBadge`). Never "delete" or "remove" (items are never deleted, D-46).
2. **What members see.** The active items of each kind, in list order, are exactly what the member Order screen and the staff "Add guest" sheet offer (`menu.ts`: `is_active = true`, `order by kind, sort_order`). Inactive items are never offered. Orders already placed keep the name they had (D-46 snapshot); the page says so wherever a name changes or an item is deactivated.
3. **Explicit center (D-30).** The page is rendered for the active center; every write names that center id (UUID-checked, never the cookie at send time); SQL decides `forbidden` / `center_inactive`. The h1 intro names the center.
4. **One write in flight per page.** While any menu write is out, every other write control on the page is `aria-disabled="true"` (never native `disabled` on the control that has focus, so focus is not lost; 08-A §12 1 pattern) and does nothing when pressed. Dialog primary buttons show "Saving…".
5. **Idempotency (D-48 as 07 amended).** One key per send attempt; the same key only after no answer (network error, timeout, 5xx); a new key after any definite answer or once a value changed (`nextKey`).
6. **Concurrency = refuse with current values** (as 08-A `settings_changed`). Every write carries what this page last saw of the item (spec-08b API §1: rename `expectedLabel`; reorder `expectedItemIds`; deactivate/reactivate the requested state itself). If the stored item differs, nothing is written and the answer is **`state_changed`**; the page re-reads, shows the current list and an alert (§3c). A missing item id at this center is handled the same way.
7. **Status = text + icon.** Inactive rows carry "○ Inactive"; errors start with "!" (`aria-hidden`); the "not orderable" notice starts with "!".
8. **No personal data.** Menu names are not personal data, but they are free text: the DB already refuses a `+91…` phone and control characters; the audit Details pass names through the existing phone mask (`maskReasonPhones`) as defence in depth (§6).
9. **Focus and announcements** follow 02/03/07/08-A: h1 `tabIndex=-1`; dialogs trap focus, Esc closes (not while busy), focus returns to the trigger unless stated; toasts `role="status"` and never the only place an error appears; errors `role="alert"`; one visually hidden polite announcer per page for move results (§2d).

---

## 1. Entry point — recommendation: a nav item "Drinks menu"

| Option | Verdict |
|---|---|
| **(a) Nav item "Drinks menu" → `/console/menu`, both console roles, `needsCenter` "Create a center first", placed after "Settings" and before "Credits · soon"** | **Recommended (UX-B1).** Menu set-up is its own job (done at center launch and when flavors change), for both roles; a center admin has no Centers page and no Settings page, so it cannot live under either. Placing it after "Settings" keeps every 08-A ordering assertion true ("Queue directly after Audit log", "Settings directly after Queue", "Credits last"). |
| (b) Tab on the Queue page ("Live queue · Daily counts · Drinks menu") | Rejected: the Queue tabs are read-only views of today's work; configuration under them is hard to find and mixes rhythms (a polling page next to a form). |
| (c) Section of the center detail page `/console/centers/<slug>` | Rejected: platform admins only; center admins (the main users) never reach it. |
| (d) Tab under Settings | Rejected: Settings is platform-admin only and platform-wide. |

**Test impact (owner ruling needed, as 08-A O-4):** 08-A A13 pins the full nav lists in `lib/console-nav.test.ts` l.128–129 (`CA_LABELS`, `PA_LABELS`) and l.141–142 (`NAV_ITEMS` labels). Option (a) needs exactly those two constant lists to gain "Drinks menu" before "Credits"; every other nav assertion stays unedited. End state:

| # | Label | Href | Roles | `needsCenter` |
|---|---|---|---|---|
| 1–6 | Centers, Staff, Members, Audit log, Queue, Settings | unchanged | unchanged | unchanged |
| 7 | **Drinks menu** | `/console/menu` | platform admin, center admin | **"Create a center first"** |
| 8 | Credits · soon | — | — | — |

Center admin sees: Staff, Members, Audit log, Queue, Drinks menu, Credits · soon. Platform admin: Centers, Staff, Members, Audit log, Queue, Settings, Drinks menu, Credits · soon. `aria-current="page"` on "Drinks menu" for `/console/menu` (existing prefix rule).

Other entries: direct URL; a link line on the Live queue page is **not** added (no 08-A page changes).

---

## 2. Drinks menu — `/console/menu`

| | |
|---|---|
| Purpose | Let the admin set what members and staff can order at the center: add, rename, reorder, deactivate and reactivate tea flavors, tea temperatures and shakes, every change audited, nothing deleted (OPS-02 flavors, O-5). |
| Who | `center_admin` (their active center) and `platform_admin` (the active center; any active center via the header picker). Staff and members never reach the console (02 admission): staff use the menu only through the Android order and guest screens. |
| Reads | `menu_items` of the rendered center, all kinds, active and inactive, under RLS (`menu_items_select`, 05: staff/center_admin of the center and all platform admins). Ordered by kind, then `sort_order`, then `id` (tie-break). |
| Writes | One `console-admin` action per change (D-22; `menu.add`, `menu.rename`, `menu.reorder`, `menu.deactivate` / `menu.reactivate`), each with `centerId`, an idempotency key and the expected values (§0 6); exactly one audit row per change, none for a `no_change`. |
| Refresh | No polling. One read per page load; after every definite answer (success, `state_changed`, `not_found`) the page re-reads (`router.refresh()`) and the list shows server state, never an optimistic order. |

### 2a. Layout (top to bottom = TAB / reading order)
1. h1 **"Drinks menu"** (`tabIndex=-1`).
2. Intro (14, muted on cream): **"What members and staff can order at {center}. Items are listed in the order members see them. Changes show the next time someone opens the order screen; orders already placed keep their names."**
3. **Not-orderable notice** (only when one or more kinds have 0 active items; lime card, ink text, "!" `aria-hidden`; static text, not a live region): **"! Members can't check in and staff can't add guests at {center} until each list has at least one active item. Missing: {Tea temperatures and Shakes}."** (list joins: "A", "A and B", "A, B and C").
4. **Offline line** (only when offline; muted, under the intro, once for the page): **"Connect to the internet to change the menu."** (The shell's "No connection" banner shows as well.)
5. Three **sections**, in this order, each a `<section aria-labelledby>` with h2: **"Tea flavors"**, **"Tea temperatures"**, **"Shakes"**. Each section (paper card, radius 24, border line):
   - Help line (14, muted):
     - Tea flavors: **"Members choose one flavor. They can also pick “Surprise me”, which chooses one of the active flavors."**
     - Tea temperatures: **"Members choose one temperature for their tea. With one active temperature it is chosen for them."**
     - Shakes: **"Members choose one shake. With one active shake it is chosen for them."**
   - Button **"Add tea flavor"** / **"Add tea temperature"** / **"Add shake"** (secondary, ≥ 48 px high), right of the h2 at ≥ 768 px, under the help line below that.
   - **Full kind (50 items, inactive included; owner 16 Dec, DB7):** the "Add …" button stays rendered and focusable, `aria-disabled="true"`, `line` fill, does nothing when pressed, and its `aria-describedby` points to a muted 14 line under it: **"This list is full: 50 tea flavors, inactive ones included. Items are never deleted; rename an inactive one and reactivate it instead."** (per kind: "50 tea temperatures", "50 shakes"). The count comes from the page read (active + inactive of that kind); the server decides (`menu_full`, §3d).
   - Section alert slot (§3c `state_changed`, `center_inactive`, row-level failures), `role="alert"`, `tabIndex=-1`.
   - **Active list**: `<ol aria-label="Active tea flavors, in the order members see them">` (per kind). Each `<li>` = one row (§2b). Empty: dashed card (§2c).
   - **Inactive list** (only when the kind has inactive items): h3 **"Inactive tea flavors"** / **"Inactive tea temperatures"** / **"Inactive shakes"** + muted line **"Not offered to members or staff. Reactivate to offer again."** + `<ul>` of rows (§2b), sorted by name (A→Z). Always expanded (lists are short; a disclosure would hide state).
6. Footer line (14): **"Every change is recorded in the Audit log."** → `/console/audit?category=menu` (category "Menu", spec-08b DB8).

### 2b. Rows
**Active row** (one line at ≥ 768 px; label on line 1 and actions on line 2 below 768 px):

| Part | Content |
|---|---|
| Position | visible "1." from the `<ol>` (native numbering; not repeated in text) |
| Name | the label, 16 ink, verbatim (no case change), wraps; long names never truncated |
| **Move up** | 48 × 48 icon button "↑" (glyph `aria-hidden`), accessible name **"Move {name} up"**. On the first row: rendered, `aria-disabled="true"`, `line` fill, name **"Move {name} up, already first"**, does nothing |
| **Move down** | "↓", **"Move {name} down"**; last row: `aria-disabled="true"`, **"Move {name} down, already last"** |
| **Rename** | text button **"Rename"**, accessible name **"Rename {name}"**, ≥ 48 px high |
| **Deactivate** | text button **"Deactivate"**, accessible name **"Deactivate {name}"**. On the only active item of the kind: `aria-disabled="true"`, does nothing, and the reason shows under the row (muted 14): **"At least one {tea flavor} must stay active. Add or reactivate another first."** (server guard `last_active_item`, §3c) |

TAB order inside a row: Move up → Move down → Rename → Deactivate. `aria-disabled` controls stay focusable so focus never jumps and screen-reader users hear why.

**Inactive row:** name, badge **"○ Inactive"** (`StatusBadge`), **"Rename"** ("Rename {name}"), **"Reactivate"** ("Reactivate {name}"). No move buttons (inactive items have no position members see).

Active rows show no badge: the section structure ("Active … in the order members see them" list vs. the "Inactive …" list with its h3 and the "○ Inactive" badge) carries state as text, never colour.

### 2c. States
| State | Behaviour and exact copy |
|---|---|
| Loading | existing console `loading.tsx` **"Loading…"** |
| Success | §2a–§2b |
| Kind empty (no items at all) | in place of the active list: dashed card **"No tea flavors yet. Add one so members can order."** / **"No tea temperatures yet. Add one so members can order."** / **"No shakes yet. Add one so members can order."**; the not-orderable notice (§2a 3) names the kind |
| Kind with only inactive items | active-list dashed card **"No active tea flavors. Reactivate one or add a new one so members can order."** (per kind); inactive list below; notice names the kind |
| New center (nothing seeded) | all three dashed cards; notice "Missing: Tea flavors, Tea temperatures and Shakes." |
| Read failed | no sections; card `role="alert"`: **"! We couldn't load the menu."** + link **"Try again"** (same URL). h1 and intro stay |
| No active center (platform admin with no active centers) | nav item disabled "Drinks menu · Create a center first"; by direct URL: h1, dashed card **"No active centers yet. Create a center to set up its menu."** + link **"Go to Centers"** |
| No permission: staff / member | never reach the console (existing admission). A signed-in center admin opening another center's id by any means cannot: the page has no center param; the cookie is a UI preference resolved by `access.ts`, and RLS + SQL authZ refuse foreign writes (`forbidden`) |
| Role removed or session ended while open | next write answers `forbidden` → section alert with existing copy **"You don't have permission to do this. Reload the page to see your current access."** + **"Reload"**; or unauthorized → existing redirect to `/console/access-changed` |
| Center deactivated while open | write answers `center_inactive` → section alert **"{center} is inactive. Menu changes are not possible."** (platform admin: **"{center} is inactive. Reactivate it before changing its menu."**) + **"Reload"**; reload lands on the existing stale-center notice (`stale-notice.ts`) |
| Center switched in the header (same tab) | page re-renders for the new center; any open dialog is gone (re-render) |
| Center switched in another tab | writes still name the center this page was rendered for (D-30), which the h1 intro names, so a change never lands on a center the admin is not looking at. After the write the refresh renders the cookie's center (existing console behaviour); the header and intro show which |
| Offline | shell banner + §2a 4 line; every write control `aria-disabled="true"`; dialogs: primary disabled with **"Connect to the internet to save."** under it |
| Double submit | §0 4: one write in flight; a second press anywhere does nothing; dialog primary shows "Saving…", Cancel disabled, Esc ignored |
| Stale / another admin changed it | §3c `state_changed` |
| Kind full (50 items of the kind, active + inactive) | that section's "Add …" is `aria-disabled` with the "This list is full: 50 {kinds}, inactive ones included. Items are never deleted; rename an inactive one and reactivate it instead." line (§2a 5); Rename, moves, Deactivate and Reactivate stay available (none changes the count); the other kinds are unaffected. A race that fills the kind while the Add dialog is open answers `menu_full` (§3d) |
| Narrow 768–1023 px | sections full width, one row per item, actions on the same line |
| Narrow < 768 px | rows stack: name line, then the action line (↑ ↓ Rename Deactivate, wrapping); "Add …" buttons full width; no horizontal scroll at 360 px; dialogs full width minus 16 px |

### 2d. Reorder (keyboard-accessible, not drag)
- **Move up / Move down** swap the item with its neighbour in the active list. Each press is **one write and one audit row** (`menu.reorder`: the page sends the kind's new full order, built from one swap, plus the order it last read; the server renumbers the kind in one transaction). No drag-and-drop in R1 (UX-B2).
- While the move is out: §0 4 (all write controls `aria-disabled`), the pressed button keeps focus.
- On success: the list re-reads; **focus is put back explicitly on the same button of the moved item** (React may move DOM nodes and drop focus, so the builder calls `focus()` after the refresh lands). If that button is now `aria-disabled` (the item reached the top or bottom), focus still goes to it (it stays focusable and says "already first"/"already last"). The page announcer (polite, visually hidden) says **"{name} moved to position {n} of {total}."**
- On `state_changed`: no move; current list shown; alert per §3c; focus to the alert.
- On no answer: section alert **"! We couldn't confirm the move. Check the list and try again."**; the list re-reads (a lost answer may have moved the item; a retry from the re-read list is a new key, because the expected order changed).
- Why not "Save order": immediate moves leave no unsaved state to lose, need no extra confirm, and menus are short (3–8 items per kind at the pilot). Cost: moving an item 5 places = 5 audit rows (acceptable; each is readable on its own).

---

## 3. Dialogs (ui-reference "Dialog", `Modal`, 420 px)

### 3a. Add — "Add tea flavor" / "Add tea temperature" / "Add shake"
- Title (h2, `tabIndex=-1`): **"Add tea flavor"** (per kind). Consequence line: **"Members and staff can choose it as soon as it is added. It goes at the end of the list; move it after."**
- Field **"Name"** (text, `inputClass`, `autocomplete="off"`, no `maxLength`, so pasted text is not silently cut). Help (12, muted, `aria-describedby`): **"1 to 40 characters. Members see this name in the app."**
- Buttons (TAB order): primary **"Add"** · **"Cancel"**. Initial focus: the Name field.
- Client checks on "Add" (trimmed value): empty → **"Enter a name."**; > 40 characters → **"Use 40 characters or fewer."**; same name as another item of the kind (case-insensitive, trimmed, active or inactive) → active: **"There is already a tea flavor called {name}."**; inactive: **"{name} is already on the list but inactive. Reactivate it instead."** Error under the field (`FieldError`), `aria-invalid`, focus stays in the field; nothing sent.
- Code: the admin never types a code; the server derives the immutable `code` from the name and makes it unique (spec-08b SQL §3). The code is never shown.
- Success: dialog closes; list re-reads (new item last in the active list); toast **"{name} added to tea flavors."** / "…to tea temperatures." / "…to shakes."; focus returns to the "Add …" button (Modal default).

### 3b. Rename — "Rename {name}"
- Title **"Rename {name}"**; consequence line **"New orders show the new name. Orders already placed keep “{name}”."**
- Field **"Name"**, prefilled, text selected on open; same help, same checks as Add (the duplicate check ignores the item itself; a case-only change such as "ginger" → "Ginger" is allowed).
- Unchanged name on "Save name": **"Nothing changed. Edit the name first."** (`role="status"`, under the field); nothing sent.
- Buttons: primary **"Save name"** · **"Cancel"**. Initial focus: the Name field.
- Success: toast **"Renamed to {new name}."**; focus returns to the row's **"Rename {new name}"** button (the opener's name changed; the builder focuses the new row button after the refresh).
- Available on active and inactive items.

### 3c. Deactivate — "Deactivate {name}?"
- Title **"Deactivate {name}?"**; consequence **"Members and staff can no longer choose {name} at {center}. Orders already placed are not changed. You can reactivate it later."**
- Buttons: primary **"Deactivate"** · **"Cancel"**. Initial focus: the title (as Settings), so the consequence is read first. Not styled as destructive (reversible).
- Success: toast **"{name} deactivated. Members can no longer choose it."**; the item moves to the Inactive list; focus goes to the **section h2** (the opener row left the active list; the h2 has `tabIndex=-1`).
- A member mid-order who already picked it gets the existing `menu_item_unavailable` copy and a re-read menu (04 behaviour, unchanged).

**Reactivate** (no dialog: positive, reversible, one press): row button **"Reactivate {name}"** → write; success: item appended to the **end** of the active list (avoids reviving an old position that no longer means anything), toast **"{name} reactivated. Members can choose it again."**, focus to the item's **"Move {name} up"** button in the active list (so the admin can place it at once).

### 3d. Results and failures (every write)
| Answer | Behaviour / copy |
|---|---|
| ok | as per action above |
| `no_change` (stored values already equal the request; rename, deactivate, reactivate, reorder only, never add: a lost-answer add is retried with the same key and replays its ok, D-48). Real cases: another admin already made the same change after this page loaded, e.g. this page shows Peach inactive and presses "Reactivate Peach" after another admin reactivated it; this page deactivates Lemon after another admin deactivated it; this page renames Ginger to "Ginger lemon" after another admin renamed it to exactly that; this page moves Lemon up after another admin made the same move | dialog (if any) closes; toast **"No change: the menu already shows this."**; re-read, so the list shows the current state; no audit row |
| `state_changed` (another admin changed this kind after the page loaded, or the item no longer matches) | nothing written; dialog closes; the kind's list re-reads; section alert (`role="alert"`, `tabIndex=-1`, receives focus): **"Another admin changed the {tea flavors}. The current list is shown; check it and try again."** It stays until the next write in that section |
| `not_found` (item id not at this center) | treated as `state_changed` |
| `name_taken` (server-side duplicate check, e.g. a race) | in the dialog, under the field: the client duplicate copy (§3a); focus to the field |
| `invalid_name` (DB check: phone-like text, control characters, length) | under the field: **"Use 1 to 40 characters, without phone numbers."** |
| `menu_full` (add when the kind already holds 50 items, inactive included; DB7) | nothing written; dialog alert (`role="alert"`, receives focus): **"This list is full: 50 {tea flavors}, inactive ones included. Items are never deleted; rename an inactive one and reactivate it instead."**; primary stays `aria-disabled`; Cancel closes; the page re-reads on close, so the section shows the full state (§2c) |
| `last_active_item` (deactivating the only active item of a kind) | dialog alert **"At least one {tea flavor} must stay active. Add or reactivate another first."**; re-read |
| `forbidden` / `center_inactive` | §2c rows (existing copy for `forbidden`) |
| `rate_limited` / `idempotency_conflict` | existing console copy **"Too many changes in a short time. Wait a minute and try again."** / **"This form changed after it was sent. Close it and try again."** |
| No answer / network / 5xx | dialog alert **"Something went wrong. Try again."**; pressing the primary again re-sends the same key; for moves see §2d |

---

## 4. What the change does elsewhere (no UI change in 08-B; stated so testers can check it)
- **Member Order screen and staff "Add guest" sheet** (Android): offer only active items, in the new order, on their next menu read (screen open). JS unchanged: no mobile change, no `packages/**` change for the UX.
- **Existing orders** keep `tea_label`/`temperature_label`/`shake_label` snapshots (D-46): the staff queue, the member visit screen, the TV (no labels) and the console are unchanged by a rename or deactivation.
- **"Surprise me"** draws only from active flavors (04 rule).

---

## 5. New and changed components (parallel-overlap impact)
| Component | Where | New / changed | Notes |
|---|---|---|---|
| `nav.ts` | existing | changed: one entry "Drinks menu" before "Credits" | needs the owner ruling in §1 for the two 08-A list constants |
| `MenuEditor` (client: sections, rows, move/announce, one-write-in-flight) | `apps/web/components/console/` | new | page-local; not shared |
| `MenuItemDialog` (Add / Rename, one component, two modes) and `DeactivateMenuItemDialog` | `apps/web/components/console/` | new | reuse `Modal`, `FieldError`, `nextKey`, button classes, `DialogAlert`; not built on `ConfirmWithReasonDialog` (no reason) |
| `StatusBadge`, `Toast`, `OfflineBanner`/`useOnline`, `loading.tsx` | existing | unchanged, reused | |
| `audit-copy.ts` | existing | changed: 5 action labels, Details and About for `menu_item` (§6), `CATEGORY_LABELS` + `menu: 'Menu'` | 07 audit tests pin existing labels only; new entries add, nothing renamed |
| `audit-query.ts`, `AuditFilters.tsx` | existing | changed: category `menu` and one filter option **"Menu"** (owner 16 Dec, DB8) | additive; existing audit tests iterate their own lists and stay green (spec-08b API §6) |
| `menu-copy.ts` (kind words, list joins, plural forms) | `apps/web/lib/` | new | web-local; no `packages/domain` change (Android E2E cache stays warm) |
No new shared UI component is proposed.

---

## 6. Audit log labels (for `audit-copy.ts`; action names per spec-08b)
| Action | "Action" column | "Details" column | "About" column |
|---|---|---|---|
| `menu.item_added` | **Menu item added** | **"Tea flavor · Ginger"** | **"Drinks menu"** |
| `menu.item_renamed` | **Menu item renamed** | **"Tea flavor · Ginger → Ginger lemon"** | "Drinks menu" |
| `menu.reordered` | **Menu order changed** | One adjacent swap (every console move): the item that moved **up**, **"Tea flavor · Lemon · position 2 → 1"**, whichever button was pressed ("Move Lemon up" and "Move Ginger down" on Ginger, Lemon are the same change and read the same). Any other shape (only reachable by a direct API call): **"Tea flavor · New order: Lemon, Peach, Ginger"** (the active items of `after` in order, joined ", "; inactive items not listed). Positions are 1-based among the active items of the kind, from `before`/`after` | "Drinks menu" |
| `menu.item_deactivated` | **Menu item deactivated** | **"Tea flavor · Ginger · Active → Inactive"** (existing `activeChange` wording) | "Drinks menu" |
| `menu.item_reactivated` | **Menu item reactivated** | **"Tea flavor · Ginger · Inactive → Active"** | "Drinks menu" |
Kind words in Details: "Tea flavor", "Tea temperature", "Shake" (from the allow-listed `kind` key). Names come from allow-listed `label` keys in `before`/`after`, passed through `maskReasonPhones`; a missing key → "—" (existing rule). Who = actor name + role (existing). Rows are center rows (`center_id` = the menu's center), so a center admin sees them for their center and a platform admin under that center's scope.

**Category (owner 16 Dec, DB8; replaces UX-B4 (a)).** The five `menu.*` actions show under a new category **"Menu"** (`menu`; the view's category expression already yields it, no view or index change). The audit Category filter gains one option **"Menu"**, placed after the existing options; the page footer link (§2a 6) opens `/console/audit?category=menu` with it selected. The column and filter word is "Menu" (the audit log names categories, not pages); the About column still says "Drinks menu" (the page the change was made on). Nothing in the existing options is renamed or reordered.

---

## 7. Copy deck (keys for the builder; web-local)
| Key | Copy |
|---|---|
| nav | Drinks menu / Create a center first |
| menu.page | Drinks menu / What members and staff can order at {center}. Items are listed in the order members see them. Changes show the next time someone opens the order screen; orders already placed keep their names. / Connect to the internet to change the menu. / Every change is recorded in the Audit log. |
| menu.notice | ! Members can't check in and staff can't add guests at {center} until each list has at least one active item. Missing: {list}. |
| menu.kinds | Tea flavors / Tea temperatures / Shakes / tea flavor / tea temperature / shake / tea flavors / tea temperatures / shakes |
| menu.help | Members choose one flavor. They can also pick “Surprise me”, which chooses one of the active flavors. / Members choose one temperature for their tea. With one active temperature it is chosen for them. / Members choose one shake. With one active shake it is chosen for them. |
| menu.lists | Active {kinds}, in the order members see them / Inactive {kinds} / Not offered to members or staff. Reactivate to offer again. |
| menu.empty | No {kinds} yet. Add one so members can order. / No active {kinds}. Reactivate one or add a new one so members can order. / No active centers yet. Create a center to set up its menu. / Go to Centers |
| menu.row | Move {name} up / Move {name} up, already first / Move {name} down / Move {name} down, already last / Rename / Rename {name} / Deactivate / Deactivate {name} / Reactivate / Reactivate {name} / At least one {kind} must stay active. Add or reactivate another first. / ○ Inactive |
| menu.announce | {name} moved to position {n} of {total}. |
| menu.add | Add {kind} / Members and staff can choose it as soon as it is added. It goes at the end of the list; move it after. / Name / 1 to 40 characters. Members see this name in the app. / Add / Cancel / Saving… / {name} added to {kinds}. |
| menu.full | This list is full: 50 {kinds}, inactive ones included. Items are never deleted; rename an inactive one and reactivate it instead. |
| menu.rename | Rename {name} / New orders show the new name. Orders already placed keep “{name}”. / Save name / Nothing changed. Edit the name first. / Renamed to {name}. |
| menu.deactivate | Deactivate {name}? / Members and staff can no longer choose {name} at {center}. Orders already placed are not changed. You can reactivate it later. / Deactivate / {name} deactivated. Members can no longer choose it. |
| menu.reactivate | {name} reactivated. Members can choose it again. |
| menu.errors | Enter a name. / Use 40 characters or fewer. / There is already a {kind} called {name}. / {name} is already on the list but inactive. Reactivate it instead. / Use 1 to 40 characters, without phone numbers. / Another admin changed the {kinds}. The current list is shown; check it and try again. / No change: the menu already shows this. / We couldn't confirm the move. Check the list and try again. / Something went wrong. Try again. / Connect to the internet to save. / We couldn't load the menu. / Try again / Reload / {center} is inactive. Menu changes are not possible. / {center} is inactive. Reactivate it before changing its menu. |
| audit | Menu item added / Menu item renamed / Menu order changed / Menu item deactivated / Menu item reactivated / Drinks menu / Menu (category and filter option) / Tea flavor / Tea temperature / Shake / position {a} → {b} / New order: {labels joined ", "} |

Reused unchanged: "You don't have permission to do this. Reload the page to see your current access.", "Too many changes in a short time. Wait a minute and try again.", "This form changed after it was sent. Close it and try again.", "Loading…", "No connection".

---

## 8. UX acceptance criteria (♿ = accessibility)
Fixtures: writes only on the ephemeral stack at a fresh `e2e-tmp-*` center (or a dedicated never-shared test center), never on the shared fixture menus of E2E Center / E2E Center B that other suites and Maestro read (`checkin.js` expects Ginger/Hot/Vanilla); never on hosted dev.

**Navigation and access**
- **UX-AC-B1** Given a center admin with an active center, then the nav reads Staff, Members, Audit log, Queue, Drinks menu, Credits · soon; given a platform admin, then Centers, Staff, Members, Audit log, Queue, Settings, Drinks menu, Credits · soon; given no active center, then "Drinks menu · Create a center first" is disabled (`aria-disabled`); on `/console/menu` "Drinks menu" has `aria-current="page"`.
- **UX-AC-B2** Given a center admin of center A, then the page lists A's items only and the intro names A; given a platform admin who switches the header to center B, then B's items show; a write sent from a page rendered for A while the cookie names B changes A only (D-30).

**List**
- **UX-AC-B3** Given the placeholder menu, then three sections "Tea flavors", "Tea temperatures", "Shakes" list Ginger, Lemon, Peach · Hot, Cold · Vanilla, Chocolate, Strawberry in that order in ordered lists named "Active {kinds}, in the order members see them"; given Peach inactive, then Peach is under h3 "Inactive tea flavors" with "○ Inactive" and has Rename and Reactivate but no move buttons.
- **UX-AC-B4** Given a center with no shakes active, then the notice "! Members can't check in and staff can't add guests at {center} until each list has at least one active item. Missing: Shakes." shows and the Shakes section shows its dashed card; given a center with no items, then "Missing: Tea flavors, Tea temperatures and Shakes."

**Add / rename**
- **UX-AC-B5** When "Add tea flavor" → Name "Mint" → "Add", then exactly one request is sent (double click included), the toast "Mint added to tea flavors." shows, Mint is the last active tea flavor, focus is on "Add tea flavor", and exactly one `menu.item_added` audit row exists, shown in `/console/audit` as "Menu item added" · "Tea flavor · Mint" · About "Drinks menu", with category "Menu"; choosing the Category filter option "Menu" (or following the page's "Every change is recorded in the Audit log." link, `?category=menu`) lists it and no non-menu row.
- **UX-AC-B6** Given names "" / 41 characters / "ginger" (Ginger active) / "peach" (Peach inactive), when "Add" is pressed, then nothing is sent and the field shows "Enter a name." / "Use 40 characters or fewer." / "There is already a tea flavor called ginger." / "peach is already on the list but inactive. Reactivate it instead." with `aria-invalid="true"` and the error in `aria-describedby`.
- **UX-AC-B7** (snapshot, D-46) Given a visit placed with Ginger, when Ginger is renamed "Ginger lemon", then the toast "Renamed to Ginger lemon." shows, focus is on "Rename Ginger lemon", one `menu.item_renamed` row reads "Tea flavor · Ginger → Ginger lemon", the existing order still carries the label "Ginger" (staff queue / `my_visits` read), and the next menu read offers "Ginger lemon"; given the unchanged name, then "Nothing changed. Edit the name first." and no request.
- **UX-AC-B20 ♿ (cap, DB7; numbered last to keep B1–B19 stable)** Given a fresh `e2e-tmp-*` center whose shakes total 50 (for example 48 active + 2 inactive, set up through the API), then "Add shake" is `aria-disabled="true"`, stays focusable, its accessible description is "This list is full: 50 shakes, inactive ones included. Items are never deleted; rename an inactive one and reactivate it instead.", pressing it opens nothing and sends nothing, and "Add tea flavor" stays enabled; given 49 shakes and the Add dialog open, when another admin adds a 50th through the API and this dialog sends "Add", then the answer is `menu_full`, nothing is written (no `menu.item_added` row), the same sentence shows as a dialog alert with focus, and after Cancel the section shows the full state.

**Reorder**
- **UX-AC-B8 ♿** Given Ginger, Lemon, Peach active, when keyboard focus is on "Move Lemon up" and Enter is pressed, then the order becomes Lemon, Ginger, Peach, focus is on "Move Lemon up, already first" (aria-disabled, still focused), the announcer says "Lemon moved to position 1 of 3.", one `menu.reordered` row reads "Tea flavor · Lemon · position 2 → 1", and the member menu read returns Lemon first. Given Ginger, Lemon, Peach again, when "Move Ginger down" is pressed, then its row reads the same "Tea flavor · Lemon · position 2 → 1". Given a direct `menu.reorder` call that changes Ginger, Lemon, Peach to Lemon, Peach, Ginger, then its row reads "Tea flavor · New order: Lemon, Peach, Ginger".
- **UX-AC-B9** Given the first row, then "Move {name} up, already first" is `aria-disabled="true"` and pressing it sends nothing; the last row's move-down likewise.

**Deactivate / reactivate**
- **UX-AC-B10** When "Deactivate Lemon" → dialog "Deactivate Lemon?" (focus on its title) → "Deactivate", then Lemon moves to "Inactive tea flavors", the toast "Lemon deactivated. Members can no longer choose it." shows, focus is on the h2 "Tea flavors", one `menu.item_deactivated` row reads "Tea flavor · Lemon · Active → Inactive", and the member menu read no longer offers Lemon; when "Reactivate Lemon" is pressed, then Lemon is last in the active list, the toast "Lemon reactivated. Members can choose it again." shows, focus is on "Move Lemon up", and one `menu.item_reactivated` row exists.
- **UX-AC-B11** Given Hot is the only active tea temperature, then "Deactivate Hot" is `aria-disabled="true"`, the line "At least one tea temperature must stay active. Add or reactivate another first." shows under the row, and pressing it sends nothing; a direct API call is refused (`last_active_item`) with no audit row.

**Concurrency, failures, offline**
- **UX-AC-B12** Given the page loaded, and another admin renames Ginger through the API, when this page renames Ginger, then nothing is written (no second `menu.item_renamed` row), the dialog closes, the Tea flavors list shows the other admin's name, and the alert "Another admin changed the tea flavors. The current list is shown; check it and try again." shows and has focus. Same for a move after another admin's move.
- **UX-AC-B13** Given offline, then "Connect to the internet to change the menu." shows under the intro, every Add/Move/Rename/Deactivate/Reactivate control is `aria-disabled` and sends nothing; given a dialog send with no answer, when the primary is pressed again, then the same idempotency key is sent; after a definite answer, a new key.
- **UX-AC-B14** Given a write in flight, then every other write control is `aria-disabled` and a press sends nothing; the dialog shows "Saving…", Cancel is disabled and Esc does not close it.
- **UX-AC-B15** Given the center deactivated by a platform admin while a center admin has the page open, when the center admin presses "Rename" → "Save name", then "{center} is inactive. Menu changes are not possible." with "Reload" shows and nothing is written; given the read fails, then "! We couldn't load the menu." + "Try again" and no sections.

**Accessibility**
- **UX-AC-B16 ♿** Given keyboard only, then after the console nav and header TAB reaches, per section: "Add {kind}" → each active row's Move up → Move down → Rename → Deactivate → each inactive row's Rename → Reactivate, then the next section, then the Audit log link; every stop shows the green focus ring; every button and the Name input are ≥ 48 px high (move buttons 48 × 48); no control is reachable only by pointer, and there is no drag handle.
- **UX-AC-B17 ♿** Given a screen reader, then each section is a region named by its h2, the active list is an `<ol>` with its accessible name, every icon button's name includes the item name ("Move Ginger down"), glyphs "↑" "↓" "○" "!" are `aria-hidden`, and the announcer is the only live region the moves use (toast aside).
- **UX-AC-B18 ♿** Given the Add, Rename and Deactivate dialogs, then focus starts on the Name field (Add, Rename) or the title (Deactivate), TAB order is primary → Cancel, focus is trapped, Esc closes (not while "Saving…"), and focus lands per §3a–§3c on close; axe 0 serious/critical on the page (success, empty, error, offline) and with each dialog open; text contrast ≥ 4.5:1 (ink on lime notice, muted on cream/paper, danger on paper); `aria-disabled` controls use `line` fill with ink text (9.87:1).
- **UX-AC-B19** Given widths 1280, 768 and 360 px, then at 360 px rows stack (name, then actions), "Add …" buttons are full width, there is no horizontal page scroll, and every target stays ≥ 48 px.

---

## 9. Owner decisions (recommended defaults; open)
- **UX-B1 Entry point.** (a) **nav item "Drinks menu"** after Settings, both roles, `needsCenter` (recommended; needs the owner ruling to change exactly the two full-list constants in `lib/console-nav.test.ts` l.128–129 and the `NAV_ITEMS` list assertion l.141–142 that read from them). (b) Queue tab, (c) center detail, (d) Settings: rejected (§1).
- **UX-B2 Reorder model.** (a) **Move up/down buttons, each move saved at once, one audit row per move** (recommended). (b) A reorder mode with "Save order" and one audit row listing the whole new order (fewer rows, but unsaved state, a leave-page guard and a bigger dialog). No drag in either.
- **UX-B3 Deactivate confirm, reactivate direct.** (a) **Confirm dialog for Deactivate (members lose a choice), no dialog for Reactivate** (recommended). (b) Both direct with toasts. (c) Both confirmed.
- **UX-B4 Audit category. Decided (owner 16 Dec, DB8):** new category **"Menu"** with its own filter option (§6); the draft's (a) "Centers and settings" is withdrawn.
- **UX-B5 Last active item guard.** (a) **Refuse deactivating the only active item of a kind** (UI `aria-disabled` + server code; recommended: otherwise one click stops every check-in and guest visit at the center, `menu_item_unavailable`). (b) Allow it with a warning in the dialog.
- **UX-B6 Duplicate names.** (a) **Refuse a name already used in the same kind, case-insensitive, active or inactive** (recommended; two "Ginger" tiles would confuse members and staff; pointing to the inactive one avoids a second item with the same name). (b) Allow duplicates.
- **UX-B7 Reactivated position.** (a) **End of the active list** (recommended). (b) Its old `sort_order` (may land between items in a meaningless place after other moves).
- **UX-B8 Item count cap. Decided (owner 16 Dec, DB7, overrides the draft's "no cap"):** at most **50 items per kind, inactive included**; the 51st add answers `menu_full`. UI: the kind's "Add …" is `aria-disabled` with the reason line, and a racing add shows the same sentence in the dialog (§2a 5, §2c, §3d, UX-AC-B20). The way out is rename + reactivate an inactive item, since items are never deleted.
- **No reason field** on menu changes (recommended: menu configuration is not a credit, override or role change; the audit row records who and what).

## 10. Notes for the architect (answered in spec-08b "Answers to the UX draft"; names reconciled)
1. **Actions:** `menu.add {centerId, kind, label}`, `menu.rename {centerId, itemId, expectedLabel, label}`, `menu.reorder {centerId, kind, expectedItemIds, itemIds}`, `menu.deactivate` / `menu.reactivate {centerId, itemId}`; all `console-admin`, D-22, one audit row, idempotent, `no_change` without a row. Codes the UX handles: `state_changed` (the page re-reads), `not_found`, `name_taken`, `invalid_name`, `last_active_item`, `forbidden`, `center_inactive`, `rate_limited`, `idempotency_conflict`, `error`.
2. **Code generation:** the UX never asks for a `code`; derive it from the label (slug) on the server and suffix on collision (`code` is unique per center + kind among all items, inactive included, and immutable).
3. **Order model:** positions shown are 1-based among active items; `sort_order` 0–999 has room, but repeated moves need either a swap of two values or a renumber of the kind (the UX is indifferent; audit `before/after` should carry positions or the UX derives them).
4. **Ties:** add `label` as a tie-break in the console read; the mobile read orders by `kind, sort_order` only, so equal `sort_order` values would show in arbitrary order on phones — the write path should keep `sort_order` unique per center + kind among active items.
5. **Audit rows:** `object_type` `menu_item` (`menu.reordered`: `center`), `before`/`after` allow-listed keys `kind`, `label`, `is_active`, `sort_order`, and for reorder `item_ids`, `labels`, `active` (positions derived); no code needed in Details. Category "Menu" (spec-08b DB8).
6. **`ops_upsert_menu_item`** stays for seeds (intent); the console never calls it.
7. **No mobile change and no `packages/**` change** are needed for this UX (Android E2E cache stays warm); copy is web-local (`menu-copy.ts`).
8. **ui-reference addition proposed** (orchestrator/owner applies): "Reorder: Move up / Move down buttons with the item name in the accessible name; first/last stay focusable with `aria-disabled` and 'already first/last'; focus re-set to the moved item's button; one polite announcement of the new position. No drag-only reordering."
