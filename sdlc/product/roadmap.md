# Roadmap: Wellness Pass
Updated: 2026-11-30 · Architecture lock: 02 · Schema lock: 02

| # | Feature slug | One-line intent | Product metric | Depends on | Touches (entities / screens / shared code) | Arch change? | Batch | Release | Status |
|---|---|---|---|---|---|---|---|---|---|
| 01 | walking-skeleton | Monorepo, Expo APK + Next.js + Supabase dev; phone+PIN sign-in; member home shell; CI + regression workflow + evidence + agents/hooks | — | — | auth, members, app shells, CI | yes | — | R1 | shipped |
| 02 | tenancy-roles | Centers, center-scoped roles, RLS isolation, platform admin, audit events | Credit accuracy | 01 | center, role, audit, RLS | yes | Seq-1 | R1 | in-progress |
| 03 | members-wallet | Admin create/search members, activation code, external subscription with order ID → credit grant; member sees per-center balance + history, switches center (MEM-02, ADM-01/02) | Credit accuracy | 02 | membership, subscription, ledger, member home, admin members | no | Seq-2 | R1 | planned |
| 04 | checkin-order | QR scan → confirm center → combined tea+shake order, tokens, 1-credit debit, duplicate/wrong-center guards (CHK-01/02, QUE-01, CRD-01) | Check-in < 60 s | 03 | visit, order, ledger, member check-in screens | no | Seq-3 | R1 | planned |
| 05 | staff-queue | Staff tea/shake queues, ≤2-tap transitions, member "Done with tea", shake unlock, single-staff counter switch, staff cancel + manual refund with reason (QUE-02/03) | Taps ≤ 2; peak wait | 04 | order states, staff screens, ledger refund | no | A | R1 | planned |
| 06 | tv-display | Center TV token board via Realtime, no personal data (DSP-01) | Queue transparency | 04 | tv route, realtime channel | no | A | R1 | planned |
| 07 | admin-override-guest | Guest/single visit; override with permission + reason; audit view (ADM-03/04) | Credit accuracy | 03 | ledger, audit, admin screens | no | B | R1 | planned |
| 08 | ops-config | Queue monitor + daily counts; center config for flavors, counters, plan templates (OPS-01/02) | Adoption | 05 | center config, admin dashboard | no | B | R1 | planned |
**Must fix before the R1 release gate:** issue #5, pin-login per-IP limit keyed on Supabase gateway addresses, not clients (per-phone lockout unaffected). Fix: trusted client-IP header if one exists, else global failed-attempt cap + per-phone limits (new decision D-19 when fixed). **Owner decision 30 Nov 19:40 IST: fix now in a separate `maint/issue-5-pin-login-ip` PR alongside 02**, so the nightly goes green again. That PR must not add migrations (02 holds the schema lock); it may reuse `auth_rate_limits`/`hit_rate_limit()` with new keys.
Later: SMS/WhatsApp OTP · iOS build · Play Store listing · offline queue resilience · queue priority/reorder rules (strict FIFO assumed until decided)

## Releases
Every release passes the Release & regression policy (architecture.md). Records and evidence live in sdlc/releases/.
- R1 — End-to-end pilot: 01–08 · test center on staging, then Pondicherry center live on prod · Status: planned

## Batches
Parallel planning checkpoint, 30 Nov 2026 (preliminary; re-confirm from each batch's plan.md "Files that change" before launch). Owner review capacity ~8 h/day → max 2 in parallel (never more than 2 independent features available).
- **Seq-1 → Seq-2 → Seq-3:** 02 tenancy-roles → 03 members-wallet → 04 checkin-order, one at a time (each needs the previous feature's schema).
- **Batch A (after 04):** 05 staff-queue ∥ 06 tv-display. Merge order 05 → 06. Schema lock → 05 (06 may need a Realtime publication change: request the lock after 05 merges, or 05 includes it). Soft overlap: 06 reads 05's order states.
- **Batch B (after 05):** 07 admin-override-guest ∥ 08 ops-config. Merge order 07 → 08. Schema lock → 07. Soft overlap: both add admin console nav entries.
- **Issue #5** (pin-login rate limit) runs now, alongside 02 (owner, 30 Nov). No file overlap with 02 except `supabase/functions/pin-login/` if 02 changes how roles are read at sign-in: #5 merges first, then 02 rebases.
- Each feature runs in its own session on `feat/<NN-slug>`; only the schema-lock holder adds migrations.
