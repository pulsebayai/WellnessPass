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

#### architect · spec 08-A technical sections · 2026-12-16
- Read: CLAUDE.md, product/architecture (D-27/D-30/D-56/D-57/D-59/D-62/D-63/D-64/D-65)/roadmap, intent.md (approved), this log, 07 spec.md + spec-07b.md (style, fix #4), ux-08a.md (designer draft, uncommitted), web console code (nav.ts, centers-query.ts(+test), CentersTable, access.ts, active-center.ts, supabase-server.ts, actions.ts, audit page/query, audit-copy.ts, AdjustCreditsDialog, proxy.ts, playwright.config.ts), console-admin `platform.settings`, migrations 0420/0610/0612/1001/1002/1202/1203/1501/1502
- Produced: spec-08a.md (Status: draft): ACs AC-A1..A21, FRs, NFRs, Data model "None", API (monitor read + GET `/console/queue/live` with 200/400/401/403 `center_unavailable`/409 `center_changed`/503, daily counts read + aggregation rules, nearest-rank percentile with exact SQL check, settings action with expected-values guard, centers `loadCenters({activeOnly})`, nav), existing code + O-4 test rows by file:line, answers to the UX draft, owner decisions A-1..A-6, proposed architecture changes (8, none applied: 07 holds the lock), risks
- State: done (draft; awaiting designer merge by orchestrator, then owner spec gate)
- Assumptions / open issues: [Certain] no migration needed; [Likely] PostgREST needs the hint `orders!orders_visit_center_fk` (unhinted = PGRST201; `orders_visit_fk` would drop guest orders); [Likely] embedded orders not cut by max_rows; [Uncertain] read performance until the P-4 dev measurement; O-4 case (a) change unnecessary under A-2 (a)
- Next: orchestrator merges ux-08a.md; owner decides A-1..A-6 (+ UX-1..UX-5); then tester test strategy

#### designer · spec UX 08-A · 2026-12-16 (committed by the orchestrator)
- Read: CLAUDE.md, product.md, architecture.md, 08 intent.md (approved 16 Dec), ui-reference.md, 07 spec.md UX §0–§11, spec-07b.md §B5/§B6/§B8, console code (ConsoleShell, nav.ts, audit page, AuditLogTable, CentersTable, centers-query, StatusBadge, OfflineBanner, loading, stale-notice, audit-copy), `staffOrderStateLabel`, `admin_set_platform_settings`.
- Produced: `sdlc/features/08-ops-config/ux-08a.md` (UX flows, states, copy, UX-AC-A1..A30); linked from spec-08a.md "UX flows & screens".
- State: done (draft).
- Assumptions: [Likely] counts as a sub-page under Queue (UX-1); [Likely] guest tag contrast from tokens; percentile method + hour buckets answered by the architect (nearest rank; visits by `accepted_at` hour, waits by `queued_at` hour).
- Next: tester — Test strategy for spec-08a; planner — AC check vs intent; then owner spec gate (A-1..A-6, UX-1..UX-5).

#### orchestrator · owner standing instruction · 2026-12-16 11:47 IST
- Owner (in meetings for a few hours): "Please proceed with your recommendation as default." Applied to every 08 gate decision until the owner returns; each decision taken this way is logged as **"owner default (16 Dec 11:47)"** with the recommended option, and the owner may reverse any of them. Not covered: merges to main and anything irreversible (explicit per-PR OK still required, CLAUDE.md).
