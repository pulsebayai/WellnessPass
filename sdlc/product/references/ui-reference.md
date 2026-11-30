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
- **Error:** text in danger under the field, announced (`accessibilityLiveRegion="polite"` / `role="alert"`); never colour alone (prefix icon "!").
- **Offline:** lime banner at top "No connection" with icon; actions that need the server disabled.
- **Empty:** dashed-border card, one sentence of what happens next.
- **Locked:** card with minutes remaining + "Ask your center admin".
Status always uses text + icon, never colour alone. Active center name is shown wherever a balance appears (from 03).
