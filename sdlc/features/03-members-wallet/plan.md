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
