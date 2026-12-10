# Wellness Pass — working rules for Claude
@sdlc/product/product.md
@sdlc/product/architecture.md
@sdlc/product/roadmap.md

## Active feature
Determined by branch: a branch containing <NN-slug> (default `feat/<NN-slug>`) → sdlc/features/<NN-slug>/. At session start read its plan.md (checkboxes + latest session log + last role handoff). On main: product-level work only.

## Verification commands (must all pass before a step is done; added in 01-walking-skeleton)
- `pnpm lint` → 0 errors
- `pnpm typecheck` → 0 errors
- `pnpm test` → all pass (Vitest + jest-expo)
- `pnpm test:db` → all pass (pgTAP; CI only)
- `pnpm test:functions` → all pass (Deno, against a running stack; CI only)
- `pnpm test:e2e` → all pass (Playwright web)
- `pnpm test:e2e:android` → all pass (Maestro; labelled PRs + nightly)
- `pnpm build` → exits 0

## Role orchestration
All roles run on Opus 5.5 (`.claude/agents/`). Planner: intent, plan. Architect: spec technical sections, architecture.md, locks. Designer: UX flows and states. Tester: tests first, fixtures. Builder: code and migrations for approved steps only. Verifier and reviewer: read-only. Builder never edits test paths (see architecture.md → Test paths); tester never edits source. Max 3 builder fix attempts per step, then log `Blocked - needs <role>`. Handoff = plan.md session log. Commit prefixes: plan:, arch:, design:, test:, build:.

## Step loop — fast lane (owner, 4 Dec 2026; D-44)
Loop per step or batch: **tester (writes tests, pushes, confirms red in CI) → builder → verifier once (on green CI) → tick.** No separate "verifier red" pass.
- **Tester confirms red itself** and records in its handoff: CI run id, the failing test names and the failure reason (one line each). Tester still never writes implementation (author ≠ checker).
- **Verifier, once, after the builder:** reads the tester's red run with `gh run view <id> --log-failed` and confirms it failed for the stated reason (not a syntax/setup error), then checks the green run, the diff scope, test-path rules and that no test was weakened. A red run that failed for the wrong reason is a FAIL → tester.
- **Read only the job you need.** Every CI run still runs all jobs; for red checks, read the result of the job that holds the step's tests (`unit` ≈ 1 min, `db` ≈ 2 min, `functions` ≈ 3 min) as soon as it finishes; do not wait for `web e2e`. Run unit tests locally before pushing. A step/batch is done only on a **full green run** of its last commit.
- **Batches.** Low-risk steps listed together in plan.md "Fast-lane batches" run as one loop: one `test:` commit, one red run, one builder pass, one green run, one verifier pass, then all its boxes are ticked. **Never batched (always single):** migrations, RLS/grants/policies, ledger/credit writes, PIN/auth/session, consent, scripts that receive service keys or DB URLs, CI workflow changes, merge checkpoints (A19, B7).
- **Verifier checklist by step type** (check these, do not re-read the whole spec): *web UI/e2e* — AC copy exact, centerId passed explicitly (D-30), phones masked in lists (D-27), no test edited; *mobile* — `mobile-native-unchanged` green, no native dep or app.json change (AC-28); *script/CI* — target guard first, no secret in logs; *any* — files ⊆ "Files that change", commit prefixes per role.
- **Testability IDs (owner, 10 Dec 2026):** when the tester's handoff for a step lists the testIDs its tests and flows need (ID, element, screen), the builder adds them in the same pass as the step's code, with no separate tester round. The tester still writes and owns every test and flow; the builder still never edits test paths. The verifier checks that every added testID is on the tester's list and adds no accessibility props.
- **Trivial steps** (no product code and no new test, e.g. a measurement or a recorded decision) may be done by one role with a verifier check at the end.

## Rules
- Follow the AI-native SDLC session start/end routines.
- Never edit, weaken or delete a test to make it pass; fix the code.
- Never work directly on main except roadmap/product docs (with user OK).
- On a feature branch, do not edit roadmap.md, and edit architecture.md only if this feature holds the architecture lock.
- Only the feature holding the schema lock may add database migrations.
- Every PR runs the full suite (Maestro exception: D-07). Every release follows the Release & regression policy (staging gate, manual checklist on a real Android phone, evidence in sdlc/releases/). Never run data-writing tests against prod.
- Never put real member names or phone numbers in fixtures, logs or screenshots.
- Credits change only through ledger entries; never UPDATE or DELETE ledger rows.
