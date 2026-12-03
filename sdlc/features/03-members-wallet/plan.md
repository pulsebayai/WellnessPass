# Plan: Members and per-center credit wallet
Spec: ./spec.md · Status: not started (Stage 3a follows the spec gate)

## Files that change
## Migrations
## Steps
## Risks
## Proof of done
## Deviations from plan
## Session log

### 2026-12-03
- Done: 03 started on main (roadmap PR #32: in-progress, schema + architecture locks → 03, Arch change → yes, 02 carry-overs to a separate maint PR). Intent drafted by planner; owner answered 4 scoping questions (2 milestones + maint PR; reuse temporary PIN, no activation code; capped grant + void; opening-balance entry type) and approved the intent with O-1..O-7 (incl. consent, O-7).
- In progress: Stage 2 spec.
- Blocked / failing: none for 03. Product-level: scheduled nightly `regression.yml` has not fired since 1 Dec (cron fix a20f0e3 did not help); manual runs cover it (05:55 UTC 3 Dec green). Maintenance issue to open on main.
- Next step: architect (technical sections) ∥ designer (UX flows & screens), then tester (Test strategy), planner AC check; orchestrator merges spec.md → owner gate.
- Decisions made (cross-cutting → flag for architecture.md; 03 holds the lock once #32 merges): auth bullet "activation code + PIN set-up arrive in 03" is superseded by temporary PIN reuse (owner, 3 Dec); O-7 consent on membership.

#### planner · intent · 2026-12-03
- Read: CLAUDE.md; sdlc/product/{product,architecture,roadmap}.md; 02 intent.md; 02 spec.md/plan.md (grepped for 03 items); PRD v0.2 (MEM-02, ADM-01/02, §6, §9, §11, §13.2–13.5)
- Produced: sdlc/features/03-members-wallet/intent.md (approved by owner 3 Dec; committed by orchestrator)
- State: done
- Assumptions / open issues: [Certain] owner decisions 1–4 + O-1..O-7 and D-17 encoded; debits/refunds reserved for 04/05; 02 carry-overs out of scope. [Likely] balance derived as SUM (architect confirms); 03-B is EAS Update only; p95 targets reuse 02's numbers (architect confirms); ~2.5–3 weeks, day-7 tripwire. [Uncertain] whether console member pages can reuse `AddPersonDialog`/`PersonDetail` without restructuring (architect + designer).
- Next: architect ∥ designer — draft spec.md technical and UX sections from intent.md

#### architect · spec (technical) · 2026-12-03
- Read: CLAUDE.md; product/architecture/roadmap; 03 intent/plan; 02 spec; supabase migrations M1–M5, console-admin, _shared, seed-fixtures, web console, mobile home; test lists 0008/0009/0010
- Produced: spec.md technical sections (AC-1..32, isolation matrix, FR/NFR, M1/M2 DDL + triggers + RLS + grants + downs, API/codes/reads, proposed architecture edits 1–11 + D-35..D-43, risks); fix round after owner answers (Q3 rejected → RESTRICT + `history_immutable`; backstop trimmed; DEV_DB_URL guard; fixtures read-only)
- State: done (draft for owner gate)
- Assumptions / open issues: [Certain] 03 holds both locks (#32). [Likely] SUM meets p95 ≤ 50 ms DB on volume; fingerprint CLI in CI. [Uncertain] pooler URL shape vs guard (proven when owner adds DEV_DB_URL).
- Next: owner gate; then architect applies architecture.md edits under the lock

#### designer · spec UX · 2026-12-03
- Read: 03 intent/spec; 02 spec UX; web console + mobile UI code; references/ui-reference.md; prototype v0.3
- Produced: spec.md "UX flows & screens" §0–§13, UX-AC-1..33, copy deck; fix round (weak_pin every add, owner cuts, Q1/Q2/Q4 copy, read-only fixtures)
- State: done (draft for owner gate)
- Assumptions / open issues: [Likely] admins may attach their own phone (AC-18 covers membership-addressed writes only); deactivated-only member lands on "No center yet"
- Next: tester

#### planner · AC check · 2026-12-03
- Read: 03 intent/plan/spec; 02 plan step count
- Produced: report only (coverage, scope creep, conflicts, size). Gaps (metric 7, O-5 opening balance while paused, O-7 consent in audit) closed by architect fix round.
- State: done
- Assumptions / open issues: [Likely] 03-A ≈ 5–8 working days, on the day-7 tripwire; owner declined moving the volume seed to 03-B
- Next: owner gate

#### tester · test strategy · 2026-12-03
- Read: architecture; 03 intent/spec/plan; existing pgTAP, Deno, Playwright, Maestro, jest suites; docs/test-data.md
- Produced: spec.md "Test strategy" (AC/UX-AC → test map, volume/timing, characterization, intentional changes #1–#10, fixtures/pools, manual items)
- State: done (draft for owner gate)
- Assumptions / open issues: [Certain] changes #1–#10 checked against real files, none weaker. [Uncertain] AC-28 fingerprint baseline commit (the 02-B release) to be named in plan 3a. Note for builder: docs/test-data.md "seed writes no audit rows" is no longer true on a first seed.
- Next: orchestrator → owner gate

#### orchestrator · spec merge · 2026-12-03
- Merged spec.tech + spec.ux into spec.md; owner answers (Q1/Q2/Q4 accepted, Q3 rejected = never delete, 50 ms DB perf gate, backstop + UI trims, volume seed stays in 03-A) dispatched to roles; dropped UX-AC-14's untestable Void-dialog clause per the owner's copy-only cut. Branch merged with main (#32 locks) via merge commit.

#### orchestrator · spec gate · 2026-12-03
- Owner approved spec.md (a33c582), incl. intentional test changes #1–#10 and D-35..D-43.
- Next: architect applies architecture.md edits 1–11 under the lock ∥ planner drafts plan.md (Stage 3a) → architect review → tester annotations → owner gate.
