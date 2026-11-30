# Product: Wellness Pass
Owner: Sid Krishnaraj · Mode: new · Status: approved · Updated: 2026-11-30

## Vision
Your wellness membership, simplified: a member walks in, scans, and is served in order, with a credit balance they can trust, at every center they belong to.

## Target users
- **Member**: visits a nutrition/wellness center for a tea + shake; Android app.
- **Counter staff**: prepares and serves tea and shakes, often one person covering both counters; Android app, one-handed.
- **Center admin**: onboards members, records externally bought plans, fixes exceptions; desktop web.
- **TV display**: read-only token board in the center.
- **Platform admin**: manages centers across the network.

## Core problem
Members are looked up in paper registers, visits and drink credits are stamped by hand, tea and shake counters re-look-up the same member, and peak-time serving order is unclear. Externally bought plans are copied into records by hand, so balances, pauses and exceptions are unreliable.
Today's workaround: registers, stamps, verbal coordination. Cost: slow peak service, disputed balances, no usable visit data.

## Product metrics (pilot hypotheses, PRD §3)
| Metric | Target | Baseline |
|---|---|---|
| Median QR check-in → queue entry | < 60 s | not measured |
| Peak wait time vs baseline | ≥ 25 % reduction | **must be measured on paper before pilot** |
| Credit accuracy: every serve reconciles to a ledger entry | 100 %, no silent changes | n/a |
| Staff taps per order state change | ≤ 2 | n/a |
| Pilot visits recorded digitally | ≥ 80 % after training | 0 % |

## Principles
1. **Speed at the counter wins.** Peak-time screens capture only what is essential; anything else waits for the admin console.
2. **The ledger is the truth.** Balances are derived from immutable entries; corrections are compensating entries, never edits or deletes.
3. **Center isolation is enforced by the database, not the UI.** Separate wallet per member per center; no pooled credits.
4. **The server confirms every queue and credit mutation.** No optimistic double orders; idempotent requests.
5. **Collect the minimum member data.** The TV board never shows personal identifiers.

## Non-goals (MVP)
Online payments and Herbalife integration · inventory/forecasting · weight, medical or health records, coaching · marketing automation and analytics segmentation · public center discovery/marketplace · iOS app and Play Store listing (R1 ships sideloaded Android APKs) · SMS/WhatsApp OTP in R1.

## Current state
New product. PRD v0.2 + clickable prototype v0.3 in `Product Requirement /`. 01 walking skeleton shipped to dev (30 Nov): phone + PIN sign-in on Android APK and web console; CI, regression and evidence kit in place.
