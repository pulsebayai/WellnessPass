# Roadmap: Wellness Pass
Updated: 2026-11-30 · Architecture lock: none · Schema lock: none

| # | Feature slug | One-line intent | Product metric | Depends on | Touches (entities / screens / shared code) | Arch change? | Batch | Release | Status |
|---|---|---|---|---|---|---|---|---|---|
| 01 | walking-skeleton | Monorepo, Expo APK + Next.js + Supabase dev; phone+PIN sign-in; member home shell; CI + regression workflow + evidence + agents/hooks | — | — | auth, members, app shells, CI | yes | — | R1 | shipped |
| 02 | tenancy-roles | Centers, center-scoped roles, RLS isolation, platform admin, audit events | Credit accuracy | 01 | center, role, audit, RLS | yes | — | R1 | planned |
| 03 | members-wallet | Admin create/search members, activation code, external subscription with order ID → credit grant; member sees per-center balance + history, switches center (MEM-02, ADM-01/02) | Credit accuracy | 02 | membership, subscription, ledger, member home, admin members | no | — | R1 | planned |
| 04 | checkin-order | QR scan → confirm center → combined tea+shake order, tokens, 1-credit debit, duplicate/wrong-center guards (CHK-01/02, QUE-01, CRD-01) | Check-in < 60 s | 03 | visit, order, ledger, member check-in screens | no | — | R1 | planned |
| 05 | staff-queue | Staff tea/shake queues, ≤2-tap transitions, member "Done with tea", shake unlock, single-staff counter switch, staff cancel + manual refund with reason (QUE-02/03) | Taps ≤ 2; peak wait | 04 | order states, staff screens, ledger refund | no | — | R1 | planned |
| 06 | tv-display | Center TV token board via Realtime, no personal data (DSP-01) | Queue transparency | 04 | tv route, realtime channel | no | — | R1 | planned |
| 07 | admin-override-guest | Guest/single visit; override with permission + reason; audit view (ADM-03/04) | Credit accuracy | 03 | ledger, audit, admin screens | no | — | R1 | planned |
| 08 | ops-config | Queue monitor + daily counts; center config for flavors, counters, plan templates (OPS-01/02) | Adoption | 05 | center config, admin dashboard | no | — | R1 | planned |
**Must fix before the R1 release gate:** issue #5, pin-login per-IP limit keyed on Supabase gateway addresses, not clients (per-phone lockout unaffected). Fix: trusted client-IP header if one exists, else global failed-attempt cap + per-phone limits (D-16).
Later: SMS/WhatsApp OTP · iOS build · Play Store listing · offline queue resilience · membership expiry/pause policy (decision pending, PRD §12) · queue priority/reorder rules (strict FIFO assumed until decided)

## Releases
Every release passes the Release & regression policy (architecture.md). Records and evidence live in sdlc/releases/.
- R1 — End-to-end pilot: 01–08 · test center on staging, then Pondicherry center live on prod · Status: planned

## Batches
(filled in by the Parallel planning checkpoint; candidates after 04 ships: 05 ∥ 06, and 07 ∥ 08 later)
