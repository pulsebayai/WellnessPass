# Plan: 08 ops-config
Spec: ./spec.md · Status: not started (intent draft only)

## Session log
### 2026-12-12
- Done: owner scope decisions (11:20 IST): 08-A no-migration (queue monitor + daily counts, poll-interval settings UI, centers list active-by-default), 08-B audited menu config after 07's locks; counters and plan templates → Later; monitor for center + platform admins only. Roadmap PR #114 merged. Planner drafted intent.md (e60e9a2, Status: draft, O-1..O-10 open).
- In progress: none.
- Blocked / failing: **parked by the owner (12 Dec 11:22): 08 waits until 07 ships** (review capacity and usage limits).
- Next step: after 07 merges, rebase on main, re-check the planner's code facts (07 changes visits/audit/nav), then the intent gate (O-1..O-10, incl. O-9 ruling on 3 existing tests). 08-B no longer needs a lock slot once 07 has released both locks.
- Decisions made (flag for architecture.md): none.

#### planner · intent · 2026-12-12
- Read: CLAUDE.md, product/architecture/roadmap, PRD §7, 07 intent, console + migrations cited in intent.md
- Produced: intent.md (e60e9a2)
- State: done (draft; awaiting owner gate)
- Assumptions / open issues: [Uncertain] count performance at pilot volume (O-7 measurement); [Uncertain] paper tally and wait baseline match O-1/O-8
- Next: owner — intent gate after 07 ships

### 2026-12-16
#### planner · intent refresh · 2026-12-16
- Read: CLAUDE.md, product/architecture (D-62..D-65)/roadmap, 07 spec.md + spec-07b.md + plan-07b.md (B14–B16), merged code at cd626da (nav.ts, console-nav.test.ts, supabase-server.ts, actions.ts, centers-query.ts(+test), console-a11y/centers/audit-log specs, access.ts, console-admin `platform.settings`, migrations 20261204000001…20261215000002, seed-volume)
- Produced: intent.md refreshed (Status: draft): "What 07 changed" section; daily counts split by `visits.kind`, credit-backs over member visits only, guest drinks served without a credit, tokens used + guests/hour as a signal (no alert); nav after "Audit log"; lock timing (08-A build after 07 B15, 08-B migration after B16; R-7 loan note); settings e2e vs `audit-log.spec.ts` UX-AC-21 shared row; decisions P-1..P-8; open questions renumbered O-1..O-5
- State: done (draft; awaiting owner intent gate)
- Assumptions / open issues: [Certain] citations re-read at cd626da; [Likely] PostgREST aggregates off; 08-A 6–7 days; [Uncertain] count read performance (P-4 measurement), paper tally / wait span match (O-1)
- Next: owner — intent gate (O-1..O-5, P-1..P-8 overridable); then architect/designer spec for 08-A
