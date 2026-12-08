# Roadmap: Wellness Pass
Updated: 2026-12-08 · Architecture lock: none · Schema lock: none (Batch A: → 05 at its planning checkpoint)

| # | Feature slug | One-line intent | Product metric | Depends on | Touches (entities / screens / shared code) | Arch change? | Batch | Release | Status |
|---|---|---|---|---|---|---|---|---|---|
| 01 | walking-skeleton | Monorepo, Expo APK + Next.js + Supabase dev; phone+PIN sign-in; member home shell; CI + regression workflow + evidence + agents/hooks | — | — | auth, members, app shells, CI | yes | — | R1 | shipped |
| 02 | tenancy-roles | Centers, center-scoped roles, RLS isolation, platform admin, audit events | Credit accuracy | 01 | center, role, audit, RLS | yes | Seq-1 | R1 | shipped (dev, 3 Dec: A #19, B #25) |
| 03 | members-wallet | Admin create/search members (temporary PIN, reuses 02), external subscription with order ID → capped credit grant + void, opening balances, manual pause (D-17); member sees per-center balance + history, switches center (MEM-02, ADM-01/02). Milestones A: schema + console · B: member app | Credit accuracy | 02 | membership, subscription, ledger, member home, admin members | yes | Seq-2 | R1 | shipped (dev, 5 Dec: A #36, AC-30 fix #41, B #43) |
| 04 | checkin-order | QR scan → confirm center → combined tea+shake order, tokens, 1-credit debit, duplicate/wrong-center guards (CHK-01/02, QUE-01, CRD-01) | Check-in < 60 s | 03 | visit, order, ledger, member check-in screens | yes (D-45..D-50: visits/orders/menu, first debit path, QR link, token rules) | Seq-3 | R1 | shipped (dev, 8 Dec: A #48, B #53) |
| 05 | staff-queue | Staff tea/shake queues, ≤2-tap transitions, member "Done with tea", shake unlock, single-staff counter switch, staff cancel + manual refund with reason (QUE-02/03) | Taps ≤ 2; peak wait | 04 | order states, staff screens, ledger refund | no | A | R1 | planned |
| 06 | tv-display | Center TV token board via Realtime, no personal data (DSP-01) | Queue transparency | 04 | tv route, realtime channel | no | A | R1 | planned |
| 07 | admin-override-guest | Guest/single visit; override with permission + reason; audit view (ADM-03/04) | Credit accuracy | 03 | ledger, audit, admin screens | no | B | R1 | planned |
| 08 | ops-config | Queue monitor + daily counts; center config for flavors, counters, plan templates (OPS-01/02) | Adoption | 05 | center config, admin dashboard | no | B | R1 | planned |
**Must fix before the R1 release gate:** issue #5 — done (D-19, PR #15). Issue #44 (Android Maestro cold-start flake): diagnostics shipped in 04 (D-52); 4 hits classified as an emulator `pm clear`/relaunch race, not the app; fix = wait until the clear-data task is gone before launch + one guarded relaunch only when no app process exists (owner 8 Dec, separate PR after 04); then the crash gate (`crash_anr` → CI failure) after ≥ 5 clean runs, owner decision. From 04 (owner scope freeze, 8 Dec): #64 EAS env guard `EXPO_PUBLIC_WP_SCAN_HOOK="0"` for dev/staging/prod builds and updates, and #69 own not-found screen (default echoes the link URL and shows a Sitemap) — both before the first staging APK; #63 `FIXTURE_PIN` out of the android-e2e job log; #65 (spec Risk 20) cold start with an expired token and a failed refresh shows Sign in; #62 mobile hardening; #66 diagnostics follow-ups; #68 status-screen footer under the navigation bar. Before the first staging/prod APK: `vars.SENTRY_ORG` + `secrets.SENTRY_AUTH_TOKEN` on those environments (PR #42). Carried from 02, now a separate maint PR alongside 03, gates R1 not 03 (owner, 3 Dec): UX-AC-16 Android per-field hint on Set a new PIN; tests for the console's "couldn't load" cards (UX-AC-27b); double-submit e2e beyond Add (UX-AC-14); public `unstable_rethrow` in dialogs; staging gets its own allow-list, not SAFE_REFS (D-31). Manual on staging: UX-AC-27(a) render, TalkBack, Metric 4 stopwatch.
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
