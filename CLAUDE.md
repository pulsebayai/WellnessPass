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

## Rules
- Follow the AI-native SDLC session start/end routines.
- Never edit, weaken or delete a test to make it pass; fix the code.
- Never work directly on main except roadmap/product docs (with user OK).
- On a feature branch, do not edit roadmap.md, and edit architecture.md only if this feature holds the architecture lock.
- Only the feature holding the schema lock may add database migrations.
- Every PR runs the full suite (Maestro exception: D-07). Every release follows the Release & regression policy (staging gate, manual checklist on a real Android phone, evidence in sdlc/releases/). Never run data-writing tests against prod.
- Never put real member names or phone numbers in fixtures, logs or screenshots.
- Credits change only through ledger entries; never UPDATE or DELETE ledger rows.
