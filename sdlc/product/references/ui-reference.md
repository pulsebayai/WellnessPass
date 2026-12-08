# UI reference (designer) — from prototype v0.3
## Tokens
| Token | Value | Use |
|---|---|---|
| cream | #f6f6ef | app background |
| paper | #fffefa | cards, inputs |
| ink | #173b32 | primary text; TV background |
| green | #245c48 | primary buttons, links, focus ring |
| lime | #c8df85 | accent, offline/info banner background (ink text) |
| mint | #dcebe1 | success/subtle surfaces |
| muted | #5c6e65 | secondary text (darkened from prototype #71847b to reach ≥ 4.5:1 on cream) |
| line | #e3e8de | borders |
| danger | #9b2c1f | error text (≥ 4.5:1 on paper/cream) |
## Type and layout
System font. Sizes: 12 caption · 14 body-small · 16 body · 20 title · 28 screen title · TV ≥ 48. Radius: inputs/buttons 12, cards 24. Spacing scale 4/8/12/16/24/32.
Touch targets ≥ 48 dp (staff ≥ 56 dp for queue actions in 05). Primary button full width, height 52.
## State patterns
- **Loading/submitting:** button label changes ("Signing in…") + spinner; inputs disabled; no second submit.
- **Disabled (from 04, 7 Dec):** `line` fill with ink text (9.87:1), no opacity fade, never muted on line (4.35:1); `accessibilityState.disabled` / `aria-disabled`; the reason is visible directly under the control in muted on cream or paper. Applies to choice tiles too (04 follow-up, 7 Dec): a locked unselected tile is `line` fill + `line` border with ink label and ink sub-text; a locked selected tile keeps mint + green border + "✓"; the reason is shown once by the busy button or alert, not per tile.
- **Spinner with text:** one accessible element labelled with the text; the spinner itself is hidden from assistive tech, so it is read once.
- **Error:** text in danger under the field, announced (`accessibilityLiveRegion="polite"` / `role="alert"`); never colour alone (prefix icon "!"). Android exception (04, 7 Dec): when focus moves to the error or its field after a submit press, the error is not also a live region (focus or announce, never both).
- **Offline:** lime banner at top "No connection" with icon; actions that need the server disabled.
- **Empty:** dashed-border card, one sentence of what happens next.
- **Locked:** card with minutes remaining + "Ask your center admin".
- **Dialog (web):** paper modal 420 px, radius 18, title + one-line consequence, primary first in tab order, Cancel always present; focus trapped, Esc closes, focus returns to the trigger. Destructive dialogs default-focus Cancel and use danger text on `#f7e8df` for the confirm button.
- **Reason field:** label "Reason", required for audited destructive or reversing actions, 3–200 characters trimmed (matches the DB/API), error "Enter a reason (at least 3 characters)."
- **One-time secret panel:** large monospaced digits (28 px, spaced), "It won't be shown again.", single "Done"; digits announced one by one; gone from the DOM after Done.
- **Masked phone:** `+91 •••••• 1234` in lists, tables, toasts and panels (read as "phone ending 1 2 3 4"); the full number only on a person's detail view and in entry fields. Lists are rendered masked on the server.
- **Session ended:** when access changes (role removed, PIN reset, session revoked), sign out locally and show the sign-in screen with the info line "Your access changed. Please sign in again." (polite, not an error).
- **Status badge:** `● Active` (green on mint), `○ Inactive` (muted on line), `! Must set PIN` (ink on lime); text + icon always.
- **Toast:** ink background, paper text, bottom centre, `role="status"`, 4 s; never the only place an error appears.
- **Console width:** designed ≥ 1024 px, usable at 768 px, < 768 px stacked rows + "Menu" button.

Status always uses text + icon, never colour alone. Active center name is shown wherever a balance appears (from 03) and on every console page (header label); the Android staff home lists the assigned center names (a mobile active-center choice arrives in 04/05).
