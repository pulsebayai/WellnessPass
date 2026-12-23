# 12 UX flows & screens: Platform admins (designer draft, 22 Dec 2026)
Status: **draft** · Author: designer · Feature: 12-platform-admins (R1.1, batch R1.1-B)

Binding inputs: `intent.md` (approved 22 Dec 12:18 IST: O-1 add an existing person or a new phone with a temporary PIN; O-2 no self-removal, never zero; O-3 reset another platform admin's PIN, never own; O-4 cap 3 active; O-5 reason 3–200 chars on add/remove/reset; O-6 page `/console/platform-admins`, platform admins only; O-7 confirm dialog naming the person with masked phone, temporary PIN shown once; O-8 no notification), architecture.md (D-16, D-20, D-21, D-23, D-25, D-27, D-28, D-30, D-33, D-34, D-64; "text + icon, never colour alone"), `sdlc/product/references/ui-reference.md`, `13-qr-poster/ux.md` §1a (nav placement rule), `08-ops-config/ux-08a.md` §0 (console conventions), and the console code at this worktree: `components/console/nav.ts` (9 entries, "Check-in poster" before "Credits · soon"), `app/console/settings/page.tsx` (platform-only page: redirect to `/console`, "Network" eyebrow, `tabIndex=-1` h1, `role="alert"` error card, audit link), `components/console/StaffTable.tsx` (`MaskedPhone`, `formatAdded`, "You" tag, `StatusBadge`), `AddPersonDialog.tsx`, `PersonRowActions.tsx` (`ResetPinDialog`, Remove via `ConfirmWithReasonDialog`), `OneTimePinPanel.tsx`, `components/ui/ConfirmWithReasonDialog.tsx` (`summary` slot, `tone="danger"` focuses Cancel), `StatusBadge.tsx`, `@wp/domain` `errorCopy` (existing codes and copy), `lib/audit-copy.ts`, M 20261201000001 (`role_assignments.created_by`; bootstrap inserts without it → null).

The architect's API, action names and error codes win over any name here marked **(proposed)**; the visible copy in §6 is binding unless the owner changes it. Example data: the fixture platform admin **"E2E Platform Admin"** (viewer, `+91 90000 0xxxx`) and a **test-created platform admin**, written "{other admin}" / "the other admin" below (tests create a throwaway one from `+91 90000 5xxxx`; seed-fixtures has only one platform admin; architect ruling C-5); phones shown masked.

---

## 0. Cross-cutting rules (12)

1. **Words.** The role is **"platform admin"** (lower case in sentences, "Platform admins" as page and nav title). The page never says "owner", "super admin" or "root" (no hierarchy, intent Out of scope). "Remove" (not "revoke", "delete"): the account stays. "Reset PIN" and "temporary PIN" as on the Staff page.
2. **Masked phones only (D-27).** Every list, dialog, panel and toast shows `+91 •••••• 1234`, read as "phone ending 1 2 3 4" (`MaskedPhone`). The full number appears only in the Phone entry field of the Add dialog while typing. There is **no person detail page** for platform admins in 12 (names are plain text, not links), so the full number of another platform admin is never shown. The list is masked on the server (as `loadStaffRows`).
3. **Never self.** The viewer's own row has no Remove and no Reset PIN. The server refuses both anyway (O-2, O-3); the UI never offers them.
4. **Every write = reason + confirm + audit.** Add, Remove and Reset PIN each ask for a Reason (3–200 chars after trim, ui-reference "Reason field") and name the person with the masked phone before anything is sent (O-7). One request per confirm, idempotency key per dialog (existing `nextKey`), no optimistic change: the list refreshes from the server after success.
5. **No center.** The page and its three actions are network-wide: no active center is needed or sent, and the header's center picker does not change the page. Eyebrow "Network", as Settings.
6. **Status = text + icon.** `● Active`, `! Must set PIN` (existing `StatusBadge`); errors start with "!" (`aria-hidden`); the "You" tag is text.
7. **Focus and announcements** follow 02/03/08: h1 `tabIndex=-1`; dialogs trap focus, Esc closes (not while busy), focus returns to the trigger (or to the h1 when the trigger is gone or disabled, §3e); errors `role="alert"`; toasts `role="status"`, 4 s, never the only place an error appears.
8. **No notification (O-8).** Nothing is sent to the added, removed or reset person; the Audit log (Platform scope) is the record. The page says so (§2a 9).

---

## 1. Entry points

### 1a. Nav item (platform admin only) — binding unless the owner picks Q1 (b)
New link **"Platform admins"** → `/console/platform-admins`, roles `platform_admin` only, **no `needsCenter`** (works with no center at all, like Settings). Placed **after "Check-in poster" and before "Credits · soon"** (architect ruling C-1: this changes the full-list constants **and** the "Credits directly after Check-in poster" adjacency checks in `lib/console-nav.test.ts` l.129/201/244/254, plus the platform-admin nav order in `e2e/menu.spec.ts` l.156–165; all listed in spec "Existing code affected", pending owner OK).

| # | Label | Href | Roles | `needsCenter` |
|---|---|---|---|---|
| 1–8 | Centers, Staff, Members, Audit log, Queue, Settings, Drinks menu, Check-in poster | unchanged | unchanged | unchanged |
| 9 | **Platform admins** | `/console/platform-admins` | platform admin | — |
| 10 | Credits · soon | — | — | — |

- Platform admin sees: Centers, Staff, Members, Audit log, Queue, Settings, Drinks menu, Check-in poster, **Platform admins**, Credits · soon. With no active center the item stays **enabled** (the center-bound items are disabled as today).
- Center admin: nav unchanged (no new item).
- `aria-current="page"` on the item for `/console/platform-admins` (existing prefix rule).

### 1b. Other entries
- Direct URL `/console/platform-admins`.
- Audit log: none new (rows written by 12 appear in the Platform scope, §5).
- No link from Staff, Centers or center detail (Staff is per center, O-6).

---

## 2. Platform admins page — `/console/platform-admins`

| | |
|---|---|
| Purpose | Let a platform admin see who else can run the network, add a second (or third) platform admin, remove one, and get a locked-out platform admin back in with a new temporary PIN, without SQL. |
| Who | `platform_admin` only. A center admin (or anyone else admitted to the console) opening the URL is redirected to `/console` before any read (Settings pattern). Staff and members never reach the console (02 admission). |
| Reads | Active `platform_admin` rows of `role_assignments` (id, user, `created_at`, `created_by`) + `profiles(display_name, phone_e164)` masked on the server + `auth_pins.must_change_pin`, all under the viewer's RLS; "Added by" name via `created_by` → `profiles.display_name` where RLS lets the viewer read it (§2b). Exact read shape per spec API. |
| Writes | Add, Remove, Reset PIN — three `console-admin` actions **(proposed names: `platform_admin.add`, `platform_admin.remove`, `platform_admin.reset_pin`)**. |
| Page title | **"Platform admins · Wellness Pass"** |

### 2a. Layout (top to bottom = TAB / reading order), ≥ 768 px
1. Eyebrow (14, semibold, green, uppercase tracking): **"Network"**.
2. h1 **"Platform admins"** (`tabIndex=-1`, exactly one h1).
3. Intro (14, muted on cream): **"Platform admins can create centers, assign center admins and change network settings at every center. Keep at least two, so one can reset the other's PIN."**
4. **Header row** (flex, wraps): count line (16, ink) **"{n} of 3 platform admins"** on the left; button **"+ Add platform admin"** (primary, ≥ 48 px high) on the right.
   - At the cap (n = 3): the button is **disabled** per ui-reference (line fill, ink text, `aria-disabled="true"`, stays focusable, does nothing when pressed) and the reason is shown directly under it (14, muted), referenced by `aria-describedby`: **"You can have up to 3 platform admins. Remove one to add another."**
   - Offline: disabled the same way, reason **"Connect to the internet to make changes."** (the shell's lime "No connection" banner shows too).
5. **Single-admin note** (only when n = 1, i.e. the viewer is alone): info card (lime background, ink text, radius 24, icon "i" `aria-hidden`), not a live region: **"You're the only platform admin. Add a second one so someone can reset your PIN if you're locked out."**
6. **Table** (paper card, radius 24, border line), caption (sr-only) **"Platform admins"**, sorted by when they became a platform admin, oldest first (`created_at`, then id; matches the "Since" column; architect ruling C-3). Columns:
   | Column | Content |
   |---|---|
   | **Name** | display name, plain text (no link); viewer's own row adds the existing **"You"** tag (mint, green text). |
   | **Phone** | `MaskedPhone` (`+91 •••••• 1234`, sr "phone ending 1 2 3 4"). |
   | **Status** | `StatusBadge`: `● Active`, or `! Must set PIN` while their temporary PIN is unchanged. |
   | **Since** | `formatAdded(created_at)` ("21 Dec 2026", Asia/Kolkata). |
   | **Added by** | adder's display name; **"Initial setup"** when `created_by` is null (bootstrap, D-31); **"A former platform admin"** when the adder's name no longer resolves (removed, no other role; D-23/RLS). The viewer's own adds show the viewer's name (no "You" here). |
   | *(Actions, sr-only header "Actions")* | other rows: **"Reset PIN"** (outline, `ROW_BUTTON`) then **"Remove"** (`ROW_DANGER`), each ≥ 48 px high, accessible names "Reset PIN for {name}" / "Remove {name}" (sr-only suffix, as Staff). Viewer's own row: muted text **"Another platform admin can change your access."** (no buttons). |
7. Audit link (14): **"Past changes are listed in the Audit log."** → `/console/audit?scope=platform&category=role` (link to the Platform scope; filter key per 07; if `category=role` is not a valid value, link to `?scope=platform` only).
8. Footer note (12, muted): **"Changes take effect at once. Nobody is notified: tell the person yourself."**

No polling, no refresh button: the list re-reads after each successful change (`router.refresh()`), and on reload.

### 2b. Narrow width (< 768 px; 320 CSS px at 200 % text) — binding
- The table becomes **stacked row cards** (ui-reference "< 768 px stacked rows"; same technique as the 07 audit table-to-cards): one card per admin, in this order: Name + "You" · Phone · Status · "Since {date}" · "Added by {name}" · actions. Each value keeps a visible label ("Phone", "Status", "Since", "Added by") as a `dl`/`dt` pair so the column meaning survives without the header row.
- Actions full width, stacked, Reset PIN first, each ≥ 48 px high.
- "+ Add platform admin" full width under the count line; the cap/offline reason under it.
- No horizontal scroll; names and the masked phone wrap (the masked phone never breaks inside `•••••• 1234`: `white-space: nowrap` on the phone only); no truncation.
- Dialogs: full width minus 16 px margins (existing `Modal` behaviour below 420 px), scroll inside the dialog, buttons wrap and stay ≥ 48 px.

### 2c. States

| State | When | What the admin sees |
|---|---|---|
| **Loading** | Navigation to the page | Existing console `loading.tsx` behaviour (server-rendered page); no skeleton of our own. |
| **Success, 2–3 admins** | Normal | §2a without the single-admin note. |
| **Only you (n = 1)** | Viewer is the only active platform admin | Table with one row (yours, no actions) + the single-admin note (§2a 5). This is the page's "empty" state: the list is never empty, because the viewer is on it. |
| **Cap reached (n = 3)** | Three active platform admins (pending-PIN ones count) | "+ Add platform admin" disabled + reason (§2a 4). Remove and Reset PIN still available on the other rows. |
| **Pending PIN change on a row** | That admin has not yet changed their temporary PIN | `! Must set PIN` badge; Reset PIN and Remove offered as on any other row (a new reset replaces the temporary PIN). They count as active for the cap and for "never zero" (intent O-2). |
| **Read error** | Any of the reads fails, or 0 rows come back (impossible for a valid viewer; treated as a failed read) | h1 + intro, then alert card (`role="alert"`, paper, radius 24): **"! We couldn't load the platform admins."** + link **"Try again"** (`/console/platform-admins`). No Add button, no table. |
| **No permission** | Center admin (or a platform admin removed since the last request who still holds a center role) opens the URL | Redirect to `/console` before any read (Settings rule). Not in their nav. |
| **Access lost while on the page** | Viewer removed by another platform admin, PIN reset, session revoked | Their next action (open a dialog is client-only; the submit) or navigation hits the existing access-changed path: signed out locally → sign-in with **"Your access changed. Please sign in again."** (ui-reference "Session ended"). If they still hold a center role they can sign in again as center admin, and this page then redirects to `/console`. |
| **Offline** | `navigator.onLine` false | Shell banner "No connection"; Add, Reset PIN and Remove disabled (`useOnline`, as Staff), Add shows its offline reason. An open dialog's submit is disabled; typed values are kept. Back online: enabled again without reload. |
| **No active center** | Platform admin with no centers yet | Page works normally (it needs no center). |
| **Error (admission)** | Console admission read fails | Existing "couldn't load" layout page, unchanged. |

---

## 3. Add platform admin — dialog

Trigger: "+ Add platform admin". Reuses **`AddPersonDialog`** with a new role variant `platform_admin` (no consent box; adds the Reason field and the confirm step below) — a change to an existing console component, **not** a new shared component. If the architect prefers not to touch `AddPersonDialog` (12 runs beside 10/11, which do not touch it), a feature-local `AddPlatformAdminDialog` built from the same parts (`Modal`, `FieldError`, `OneTimePinPanel`, `suggestPin`) is equivalent; copy and behaviour below are binding either way.

### 3a. Step 1 — form
- Title (h2): **"Add platform admin"**.
- Consequence line (14): **"They will be able to manage every center. Check their phone in person before you add them."**
- Fields, in this order (labels and help exact):
  1. **"Full name"** — 2–80 chars after trim. Help (12, muted): **"Used only if this phone is new to Wellness Pass. An existing account keeps its name."**
  2. **"Phone"** — `+91` prefix shown, 10-digit Indian mobile (`normalizePhoneIN`).
  3. **"Temporary PIN"** — prefilled `suggestPin()`, editable, digits only, link-button **"New suggestion"**. Help: **"Used only if this phone is new to Wellness Pass. Hand it over in person. They must change it at first sign-in. It doesn't expire."** (the existing member help text, D-28).
  4. **"Reason"** — textarea, 3–200 chars after trim, `maxLength=200`.
- Buttons: **"Continue"** (primary, first in tab order), **"Cancel"**.
- Initial focus: Full name.
- Client validation on Continue (nothing is sent yet): errors under each field (existing copy: `invalid_name` "Enter their full name (up to 80 characters).", `invalid_phone` "Enter a 10-digit Indian mobile number.", `weak_pin` "Choose a less obvious PIN.", `reason_required` "Enter a reason (at least 3 characters)."), summary **"Fix {k} field(s) to continue."** (`role="alert"`), focus to the first invalid field.
- Phone of the viewer themself: not blocked on the client (the server answers `already_platform_admin`, §3d).

### 3b. Step 2 — confirm (same dialog, O-7)
- Title (h2, receives focus, `tabIndex=-1`): **"Make {name} a platform admin?"** ({name} = the typed full name).
- Summary line (14): masked phone `+91 •••••• 1234` (sr "phone ending …").
- Consequence (14): **"They can then create and change centers, assign center admins, reset PINs and change network settings, at every center. If this phone already has a Wellness Pass account, they keep their name and PIN. This is recorded in the audit log."**
- Reason shown read-only (14, muted): **"Reason: {reason}"**.
- Buttons: **"Make platform admin"** (primary; busy **"Adding…"** with spinner, fields locked, no second submit), **"Back"** (returns to step 1 with all values kept, focus on Full name), **"Cancel"**.
- No typed confirmation (O-7).

### 3c. Success — one-time panel (`OneTimePinPanel`, unchanged)
- **New account:** heading **"{name} is now a platform admin."**, masked phone, the PIN in large spaced digits, the panel's existing line "Hand over this temporary PIN in person. It won't be shown again. They must change it at first sign-in.", note **"They sign in to the console with this phone and PIN."**, button **"Done"**.
- **Existing account:** heading **"{name} is now a platform admin. They keep their current PIN."** (`{name}` = the account's own display name as returned by the server; if the API does not return it, the typed name — architect to confirm), masked phone, no PIN, note **"They sign in to the console with their usual phone and PIN."**, button **"Done"**.
- "Done" (or Esc) closes; toast **"{name} added as a platform admin."**; the list refreshes. The PIN and typed phone are gone from the DOM (AC-33 pattern).

### 3d. Errors after "Make platform admin"
Field errors return to **step 1** with the field marked and focused; other errors show as an alert in **step 2** (`role="alert"`, "!" prefix) and keep the dialog open.

| Code | Shown in | Copy | Extra |
|---|---|---|---|
| `invalid_name` / `invalid_phone` / `weak_pin` / `reason_required` | step 1, field | existing copy (§3a) | focus field |
| `already_platform_admin` **(proposed)** | step 2 | **"This phone already belongs to a platform admin."** | list refreshes |
| `platform_admin_cap` **(proposed)** | step 2 | **"There are already 3 platform admins. Remove one before adding another."** | "Reload" link (closes + refreshes) |
| `account_conflict` | step 2 | existing: "We couldn't add this phone number because of an account problem. Ask support to check it (code: account conflict)." | |
| `forbidden` | step 2 | existing: "You don't have permission to do this. Reload the page to see your current access." | "Reload" |
| `rate_limited` | step 2 | existing: "Too many changes in a short time. Wait a minute and try again." | |
| `idempotency_conflict` | step 2 | existing: "This form changed after it was sent. Close it and try again." | |
| `invalid_request`, `error`, network | step 2 | existing generic (`errorCopy('error')`) | same key on retry after no answer (D-48 pattern via `nextKey`) |
| access lost (redirect) | — | existing access-changed path | |

### 3e. Focus after close
Focus returns to "+ Add platform admin". If that button is now disabled because the cap was reached, it still receives focus (it stays focusable with `aria-disabled`) and its reason is read via `aria-describedby`.

---

## 4. Row actions

### 4a. Remove — `ConfirmWithReasonDialog` (unchanged component), `tone="danger"`
- Title: **"Remove {name} as a platform admin?"**
- `summary`: masked phone line (as §3b).
- Consequence: **"They lose platform admin access at once. Their account, their PIN and any roles they have at centers stay as they are. This is recorded in the audit log."**
- Reason field (component's own), confirm **"Remove"** (danger style), busy **"Removing…"**, Cancel has initial focus (destructive).
- Success: dialog closes, toast **"{name} is no longer a platform admin."**, list refreshes, focus moves to the h1 (the row and its trigger are gone).
- Errors:

| Code | Copy | Behaviour |
|---|---|---|
| `reason_required` | existing "Enter a reason (at least 3 characters)." | field error |
| `cannot_remove_self` | existing "You can't remove your own access. Ask a platform admin." | alert (defensive: never offered) |
| `last_platform_admin` **(proposed)** | **"You can't remove the last platform admin."** | alert + list refreshes (defensive: the actor is always still active, intent O-2) |
| `already_removed` | existing "{name} was already removed." | info toast, dialog closes, list refreshes |
| `not_found` | **"{name} is no longer a platform admin. The list has been refreshed."** **(new copy for the platform surface)** | alert, list refreshes |
| `forbidden` | existing forbidden copy | alert + "Reload" |
| `rate_limited`, `idempotency_conflict`, `invalid_request`, `error` | existing copy | alert |

### 4b. Reset PIN — `ResetPinDialog` with a platform variant
Reuses the existing dialog (reason + temporary PIN + one-time panel). It needs a variant that sends **no center** and calls the platform reset action (today it requires `centerId`); this is a parameter on the existing component **(proposed `pinScope="platform_admin"`)**, not a new shared component.
- Title: **"Reset PIN for {name}?"** (existing pattern), then the masked phone line (14, muted) under the title (new in this variant; O-7).
- Consequence: **"Their current PIN stops working and they are signed out everywhere. They sign in with this temporary PIN and must change it. The same PIN is used at any center where they are staff or a member."**
- Fields: Reason (initial focus), Temporary PIN (prefilled `suggestPin()`, "New suggestion", existing help "Hand this over in person. They must change it at first sign-in. It doesn't expire.").
- Buttons: **"Reset PIN"** (primary; busy "Saving…"), Cancel.
- Success: `OneTimePinPanel` heading **"New temporary PIN for {name}"**, masked phone, PIN, note **"Any lockout is cleared."** (existing), "Done" → focus back to that row's "Reset PIN"; the row's badge becomes `! Must set PIN` after the refresh. No toast (the panel is the confirmation, as Staff).
- Errors:

| Code | Copy | Behaviour |
|---|---|---|
| `reason_required`, `weak_pin` | existing | field error |
| `cannot_reset_self` **(proposed)** | **"You can't reset your own PIN here. Ask another platform admin."** | alert (defensive: never offered) |
| `not_found` | **"{name} is no longer a platform admin. The list has been refreshed."** | alert, refresh |
| `forbidden` | existing | alert + "Reload" |
| `rate_limited`, `idempotency_conflict`, `invalid_request`, `error` | existing | alert |

---

## 5. Audit log (read-only effect, no new screen)
Rows written by 12 appear under the Platform scope (`center_id` null, D-64), category "Role" **[Likely]**. Labels (proposed for `lib/audit-copy.ts`; exact action names per spec):
| Action | Label | Details line |
|---|---|---|
| platform admin added (new account) | **Platform admin added (new account)** | Subject name · reason (masked digits) |
| platform admin added (existing account) | **Platform admin added (existing account)** | as above |
| platform admin removed | **Platform admin removed** | as above |
| platform admin PIN reset | **Platform admin PIN reset** | as above |
If the architect reuses `role.assigned` / `role.removed` / `account.pin_reset`, the existing labels stay and the details line must read **"Platform admin"** as the role (never blank, never "platform_admin").

---

## 6. Copy table (exact)

| ID | Where | Text |
|---|---|---|
| P-1 | Nav label | Platform admins |
| P-2 | Page `<title>` | Platform admins · Wellness Pass |
| P-3 | Eyebrow | Network |
| P-4 | h1 | Platform admins |
| P-5 | Intro | Platform admins can create centers, assign center admins and change network settings at every center. Keep at least two, so one can reset the other's PIN. |
| P-6 | Count line | {n} of 3 platform admins |
| P-7 | Add button | + Add platform admin |
| P-8 | Cap reason | You can have up to 3 platform admins. Remove one to add another. |
| P-9 | Offline reason | Connect to the internet to make changes. |
| P-10 | Single-admin note | You're the only platform admin. Add a second one so someone can reset your PIN if you're locked out. |
| P-11 | Table caption (sr) | Platform admins |
| P-12 | Column headers | Name · Phone · Status · Since · Added by · (sr) Actions |
| P-13 | Own-row tag | You |
| P-14 | Added by, bootstrap | Initial setup |
| P-15 | Added by, unresolved | A former platform admin |
| P-16 | Own-row actions cell | Another platform admin can change your access. |
| P-17 | Row buttons (visible · accessible name) | Reset PIN · "Reset PIN for {name}"; Remove · "Remove {name}" |
| P-18 | Audit link | Past changes are listed in the Audit log. |
| P-19 | Footer | Changes take effect at once. Nobody is notified: tell the person yourself. |
| P-20 | Read error | ! We couldn't load the platform admins. ("!" `aria-hidden`) |
| P-21 | Read error link | Try again |
| A-1 | Add title | Add platform admin |
| A-2 | Add consequence | They will be able to manage every center. Check their phone in person before you add them. |
| A-3 | Name label · help | Full name · Used only if this phone is new to Wellness Pass. An existing account keeps its name. |
| A-4 | Phone label | Phone |
| A-5 | PIN label · help | Temporary PIN · Used only if this phone is new to Wellness Pass. Hand it over in person. They must change it at first sign-in. It doesn't expire. |
| A-6 | PIN link | New suggestion |
| A-7 | Reason label | Reason |
| A-8 | Step 1 buttons | Continue · Cancel |
| A-9 | Confirm title | Make {name} a platform admin? |
| A-10 | Confirm consequence | They can then create and change centers, assign center admins, reset PINs and change network settings, at every center. If this phone already has a Wellness Pass account, they keep their name and PIN. This is recorded in the audit log. |
| A-11 | Confirm reason echo | Reason: {reason} |
| A-12 | Confirm buttons · busy | Make platform admin · Back · Cancel · busy "Adding…" |
| A-13 | Success heading (new) | {name} is now a platform admin. |
| A-14 | Success note (new) | They sign in to the console with this phone and PIN. |
| A-15 | Success heading (existing) | {name} is now a platform admin. They keep their current PIN. |
| A-16 | Success note (existing) | They sign in to the console with their usual phone and PIN. |
| A-17 | Toast after Done | {name} added as a platform admin. |
| A-18 | `already_platform_admin` | This phone already belongs to a platform admin. |
| A-19 | `platform_admin_cap` | There are already 3 platform admins. Remove one before adding another. |
| R-1 | Remove title | Remove {name} as a platform admin? |
| R-2 | Remove consequence | They lose platform admin access at once. Their account, their PIN and any roles they have at centers stay as they are. This is recorded in the audit log. |
| R-3 | Remove buttons · busy | Remove · Cancel · busy "Removing…" |
| R-4 | Remove toast | {name} is no longer a platform admin. |
| R-5 | `last_platform_admin` | You can't remove the last platform admin. |
| R-6 | `not_found` (platform surface, remove and reset) | {name} is no longer a platform admin. The list has been refreshed. |
| S-1 | Reset title | Reset PIN for {name}? |
| S-2 | Reset consequence | Their current PIN stops working and they are signed out everywhere. They sign in with this temporary PIN and must change it. The same PIN is used at any center where they are staff or a member. |
| S-3 | Reset buttons · busy | Reset PIN · Cancel · busy "Saving…" |
| S-4 | Reset panel heading · note | New temporary PIN for {name} · Any lockout is cleared. |
| S-5 | `cannot_reset_self` | You can't reset your own PIN here. Ask another platform admin. |
| L-1..L-4 | Audit labels | Platform admin added (new account) · Platform admin added (existing account) · Platform admin removed · Platform admin PIN reset |
| — | Reused unchanged | `invalid_name`, `invalid_phone`, `weak_pin`, `reason_required`, `cannot_remove_self`, `already_removed`, `forbidden`, `rate_limited`, `idempotency_conflict`, `account_conflict`, generic error, "Reload", "Done", the `OneTimePinPanel` hand-over line, "Your access changed. Please sign in again." |

New error copy (A-18, A-19, R-5, R-6, S-5) lives **web-local** in `apps/web/lib/platform-admins.ts` (`platformAdminErrorCopy`, spec API §4; architect ruling C-2, owner decision 4 (a)); every other code still uses `@wp/domain` `errorCopy`, unchanged. `packages/domain` is not touched.

---

## 7. Components

- **Reused unchanged:** console shell and page pattern (Settings: eyebrow, h1, alert card, audit link, redirect for non-platform admins), `MaskedPhone`, `formatAdded`, `StatusBadge`, `OneTimePinPanel`, `ConfirmWithReasonDialog` (with `summary`), `Modal` + button classes, `FieldError`, `useOnline`, `useToast`, `nextKey`, `suggestPin`, the "You" tag style, row button classes from `PersonRowActions`.
- **Reused with a new variant (existing files, no new shared component):** `AddPersonDialog` (`role="platform_admin"`: Reason field + confirm step, no center) and `ResetPinDialog` (`pinScope="platform_admin"`: no center, masked phone line, platform consequence). The architect may instead choose feature-local copies (§3); either way `nav.ts` gains one entry.
- **New, feature-local:** `PlatformAdminsTable` (table ≥ 768 px, stacked cards below; own-row text; actions) and the page `app/console/platform-admins/page.tsx`, under `apps/web/components/console/` and `apps/web/app/console/`.
- **Parallel overlap:** `nav.ts` and `lib/console-nav.test.ts` (13 also added an item; 13 merges first in R1.1-A); `AddPersonDialog`/`PersonRowActions` are not touched by 09, 10, 11 or 13 [Likely; architect to re-confirm from their plans]; `packages/domain` is not touched (error copy web-local, ruling C-2).

---

## 8. Accessibility acceptance criteria

**UX-AC-1 (nav, role-gated).** Given a platform admin, when the console nav renders, then it has a link named exactly "Platform admins" after "Check-in poster" and before "Credits · soon", enabled even with no active center, with `aria-current="page"` on `/console/platform-admins`; given a center admin, then there is no "Platform admins" item, and opening `/console/platform-admins` lands on `/console` with no platform admin name or phone in the HTML or RSC payload.

**UX-AC-2 (arrival and headings).** Given a platform admin selects "Platform admins", when the page loads, then the `<title>` is "Platform admins · Wellness Pass", there is exactly one h1 "Platform admins" with `tabIndex=-1`, and the table has the caption "Platform admins" and column headers Name, Phone, Status, Since, Added by and an sr-only "Actions".

**UX-AC-3 (keyboard path).** Given the page with E2E Platform Admin (viewer) and the other admin, when the viewer presses Tab from the top of the main content, then focus moves: "+ Add platform admin" → "Reset PIN for {other admin}" → "Remove {other admin}" → the Audit log link; the viewer's own row has no focusable control; every focused element shows the 2 px green focus ring; Enter or Space activates each button.

**UX-AC-4 (masked phones, screen reader).** Given the page, when the accessibility tree is read, then every phone is exposed as "phone ending d d d d" (the `•` characters `aria-hidden`), no full number appears anywhere in the page's HTML or RSC payload, and the Remove and Reset PIN dialogs and the success panel also show only the masked phone.

**UX-AC-5 (self row).** Given the viewer's own row, when it is rendered, then it shows the text "You" next to the name and "Another platform admin can change your access." in the actions cell, and no "Reset PIN" or "Remove" button exists for it (in the DOM, not only hidden).

**UX-AC-6 (cap reached, disabled with reason).** Given 3 active platform admins (one of them `! Must set PIN`), when the page renders, then "+ Add platform admin" has `aria-disabled="true"`, stays in the Tab order, shows `line` fill with ink text (≥ 4.5:1), does nothing when pressed, and its `aria-describedby` points at the visible text "You can have up to 3 platform admins. Remove one to add another."; the count line reads "3 of 3 platform admins".

**UX-AC-7 (only you).** Given the viewer is the only active platform admin, when the page renders, then the count line reads "1 of 3 platform admins", the note "You're the only platform admin. Add a second one so someone can reset your PIN if you're locked out." is shown with an `aria-hidden` icon, and the note is not a live region.

**UX-AC-8 (add dialog focus and validation).** Given the Add dialog is open, then focus starts in "Full name", focus is trapped, Esc closes and returns focus to "+ Add platform admin"; when Continue is pressed with an empty name, an invalid phone and a 2-character reason, then nothing is sent, "Fix 3 fields to continue." is announced (`role="alert"`), each error sits under its field with `aria-invalid="true"` and `aria-describedby`, and focus moves to "Full name".

**UX-AC-9 (add confirm step).** Given valid step-1 values (name "Test Admin", phone 90000 5xxxx, reason "Second admin for cover"), when Continue is pressed, then the dialog shows the h2 "Make Test Admin a platform admin?" with focus on it, the masked phone, the consequence A-10 and "Reason: Second admin for cover", with buttons "Make platform admin", "Back", "Cancel" in that Tab order; "Back" returns to step 1 with every value kept and focus on "Full name"; no request has been sent before "Make platform admin".

**UX-AC-10 (one-time PIN).** Given a new phone is added, when the success panel appears, then its heading "Test Admin is now a platform admin." receives focus, the PIN is announced once as separate digits with "Hand it over in person. It won't be shown again.", the visual digits are `aria-hidden`; when "Done" is pressed, the dialog closes, the toast "Test Admin added as a platform admin." appears (`role="status"`), and the PIN is no longer in the DOM; given an existing account, then the heading ends "They keep their current PIN." and no PIN is shown.

**UX-AC-11 (busy, no double submit).** Given "Make platform admin", "Remove" or "Reset PIN" is pressed, while the request is out the button reads "Adding…" / "Removing…" / "Saving…", the fields and Cancel are disabled, Esc does nothing, and a second press sends nothing (one request per confirm, same idempotency key on a no-answer retry).

**UX-AC-12 (remove dialog).** Given the viewer presses "Remove {other admin}", then the dialog title is "Remove {other admin} as a platform admin?", the masked phone is shown, initial focus is on "Cancel", and the confirm button uses danger text on `#f7e8df` (≥ 4.5:1); when "Remove" is pressed with a reason shorter than 3 characters, nothing is sent and "Enter a reason (at least 3 characters)." is announced with focus in Reason; on success the toast "{other admin} is no longer a platform admin." appears and focus moves to the h1.

**UX-AC-13 (reset PIN dialog).** Given the viewer presses "Reset PIN for {other admin}", then the title is "Reset PIN for {other admin}?", the masked phone and consequence S-2 are shown, focus starts in Reason; on success the panel "New temporary PIN for {other admin}" with "Any lockout is cleared." appears, and after "Done" focus returns to that row's "Reset PIN" and the row shows "! Must set PIN" (text + icon).

**UX-AC-14 (server refusals announced).** Given the server answers `platform_admin_cap`, `already_platform_admin`, `last_platform_admin`, `not_found` or `forbidden`, when the answer arrives, then the exact copy from §6 appears in a `role="alert"` element inside the open dialog, prefixed by an `aria-hidden` "!", the dialog stays open (except `already_removed`, which closes with an info toast), and for `forbidden` and `platform_admin_cap` a "Reload" control is reachable by Tab.

**UX-AC-15 (status not by colour).** Given a row with a pending PIN change, when inspected, then the badge reads "Must set PIN" with an `aria-hidden` "!" (ink on lime, ≥ 4.5:1), and active rows read "Active" with "●"; the "You" tag is text (green on mint, ≥ 4.5:1).

**UX-AC-16 (targets and contrast).** Given the page at 1024 px and at 360 px wide, when measured, then "+ Add platform admin", every "Reset PIN" and "Remove", and every dialog button are ≥ 48 CSS px high and ≥ 48 px wide; muted text (intro, reasons, help, "Added by" values) on cream or paper is ≥ 4.5:1.

**UX-AC-17 (narrow width and zoom).** Given a 320 CSS px wide viewport at 200 % text zoom, when the page and each dialog are shown, then there is no horizontal scroll, each admin is a stacked card with visible labels Phone, Status, Since, Added by, actions are full width (Reset PIN first), the masked phone does not break across lines, and no label or button text is truncated.

**UX-AC-18 (offline).** Given the page is open, when the browser goes offline, then "+ Add platform admin" shows "Connect to the internet to make changes." under it with `aria-disabled="true"`, "Reset PIN" and "Remove" are disabled, and an open dialog keeps its typed values with its submit disabled; when back online, all are enabled without a reload.

**UX-AC-19 (access lost).** Given the other admin has the page open and is removed by E2E Platform Admin, when the other admin next submits any dialog or navigates, then they land on sign-in with "Your access changed. Please sign in again." (polite, not an error), and no platform admin data is shown after that.

**UX-AC-20 (axe).** Given the page (2 admins; 1 admin with note; 3 admins at cap; read-error state) and each dialog state (Add step 1 with errors, Add step 2, success panel, Remove, Reset PIN), when axe runs with WCAG 2.1 A/AA rules, then it reports 0 violations.

**UX-AC-21 (manual, staging gate: screen reader and keyboard).** Given the owner on staging as the fixture platform admin, when they add a second platform admin from a test phone using only the keyboard and a desktop screen reader (NVDA or VoiceOver), then every control name in §6 is read as written, the one-time PIN is read digit by digit once, and the second admin signs in, sets a PIN and resets the first admin's PIN (intent metric 4, stopwatch ≤ 5 min). No Android/TalkBack path exists for this feature (console only).

---

## 9. Open questions for the owner (designer recommendations)

- **Q1 Nav position.** (a) After "Check-in poster", before "Credits · soon" **(recommended: keeps every existing order assertion, as 13)** · (b) right after "Settings" (groups the two network-wide pages).
- **Q2 "Added by" column.** (a) Show it, with "Initial setup" for the bootstrap admin and "A former platform admin" when the name no longer resolves **(recommended: intent outcome lists it; cheap, `created_by` exists)** · (b) drop it; the Audit log already records who added whom.
- **Q3 Confirm before add.** (a) Confirm step shows the **typed** name + masked phone; an existing account's real name is shown only on the success panel **(recommended: one call, reuses create-or-attach, no phone lookup)** · (b) look the phone up first and confirm with the account's real name (extra read; tells the admin whether a phone has an account before adding).
- **Q4 Single-admin note.** (a) Show "You're the only platform admin…" when n = 1 **(recommended: supports metric 1, ≥ 2 admins at go-live)** · (b) no note.
- **Q5 Full phone.** (a) No detail page: other platform admins' phones are always masked **(recommended: D-27, nothing needs the full number)** · (b) a platform-admin detail view with the full number.
- **Q6 Reset scope wording.** The reset consequence says the PIN is shared with any staff/member role they hold (S-2) **(recommended: true, avoids surprise)** · (b) omit that sentence.
