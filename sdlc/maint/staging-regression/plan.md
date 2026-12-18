# Plan: maint staging-regression (R1 staging gate)
Status: approved (owner chat 17 Dec 2026 ~18:35 IST) · Base: main 8fea939

## Why
First staging regression run 50051645023 (main 8fea939) failed 3 checks, none in the product:
1. `tv-protection.spec.ts` AC-14: staging served `/tv/e2e-center` with 200 without the bypass → Vercel Deployment Protection is off on the new staging project. **Owner fixes in Vercel; no code change.**
2. `(a) Migration drift`: `supabase db diff --remote` printed only a CLI notice ("pg-delta does not manage these PostgreSQL object kinds: parameter ACL", ▲/●/│ lines) and no SQL; regression.yml counts any non-comment line as drift → false "SCHEMA DRIFT".
3. `audit-log.spec.ts:837` UX-AC-19 (N, read-only): expects 50 entries per page at E2E Center; fresh staging has 4 audit rows (dev has history). Test precondition, not product.

## Owner decisions (17 Dec)
- (3) **Owner-approved test change:** on hosted runs, UX-AC-19 (N) skips with a stated reason when E2E Center has fewer than 51 audit entries; it still runs on dev; PR CI keeps the L paging case.
- (2) **Fix the check:** the drift filter ignores Supabase CLI notice/decoration lines (not SQL) and reports them in the evidence; any SQL line still fails as before.

## Files that change
- `apps/web/e2e/audit-log.spec.ts` (tester; owner-approved change to UX-AC-19 N only)
- `.github/workflows/regression.yml` drift step filter (builder; CI change, single step)
- `scripts/tests/regression-wiring.test.sh` (tester; new cases pinning the filter: CLI notice lines → reported, not drift; any SQL line → drift)
- this plan (handoffs)

## Steps (each single; CI change never batched)
- [x] R1 tester: audit-log UX-AC-19 skip guard (count rows first; `test.skip(count < 51, 'hosted: E2E Center has <51 audit entries (fresh environment)')`), no other assertion changed. Proof: green PR CI (local case unaffected).
- [x] R2 tester: regression-wiring cases for the drift filter (red: current filter treats notice lines as drift). Builder: regression.yml filter only. Verifier: script/CI checklist.
- [x] R3 merge (owner OK), then staging regression re-run (after owner turns Vercel protection on).

## Session log

### 2026-12-17 · tester · R1 (owner-approved test change, 17 Dec)
- **Read:** CLAUDE.md, architecture.md, this plan, staging run 50051645023 (job 154299318742).
- **Produced:** `apps/web/e2e/audit-log.spec.ts` UX-AC-19 (N, read-only): after the E2E Center intro is visible, waits for the first page (an `audit-entry` or the `audit-empty` state), then `test.skip(firstPageCount < 50 || !hasOlder, 'hosted: E2E Center has fewer than 51 audit entries (fresh environment, e.g. new staging); paging is covered by UX-AC-19 (L)')`. Every existing assertion unchanged (still `toHaveCount(50)`, Newer absent, Older → Newer round trip, focus on h1); with ≥ 51 entries (dev) the test runs as before. Local stack still skips earlier (`test.skip(LOCAL…)`).
- **State:** lint and typecheck clean. Not red-first (a precondition guard, not a behaviour test); proof = green PR CI `web e2e` (local skip unchanged) and the staging re-run (R3) showing the case skipped with that reason.
- **Assumptions:** [Certain] the first page is server-rendered complete, so the count read after the first entry is visible is stable. [Likely] exactly 50 entries (no Older link) is also "fewer than 51" and skips instead of failing at the Older click.
- **Next:** R2 tester.

### 2026-12-17 · tester · R2 (red)
- **Read:** regression.yml step "(a) Migration drift", staging run 50051645023 job 154299318742 (exact CLI notice bytes).
- **Produced:** `scripts/tests/regression-wiring.test.sh` case 37 (behavioural): the drift step's run text from the `supabase db diff --remote` line to the end of the step is executed with `bash -e` in a scratch dir (`scripts/` symlinked), a stub `supabase` on PATH printing a fixture as `db diff` stdout. Cases: A notice only (exact text of run 50051645023: `│`, `▲  pg-delta does not manage …`, `│`, `●  Request pg-delta support:`, `│    supabase issue feature …`, 12 blank lines) → exit 0, drift.txt "live public+private schema matches migrations", no "SCHEMA DRIFT", and the notice reported in some test-results/ file other than schema-diff.sql/.log/-objects.sql (e.g. a notices file like default-privileges.sql); B notice + `CREATE TABLE public.x ();` and a GRANT line + notice → non-zero, SCHEMA DRIFT, SQL printed; C ALTER DEFAULT PRIVILEGES alone and with the notice → not drift, lines still in default-privileges.sql; D empty, comments only → not drift, bare SQL → drift. regression.yml not edited.
- **State:** local `bash scripts/tests/regression-wiring.test.sh`: cases 1–36 ok; case 37 fails only on 7 checks: A (exit 0, matches-migrations, no SCHEMA DRIFT, notice reported) and C notice + ADP (exit 0, matches-migrations, no SCHEMA DRIFT); reason: the current filter `grep -Eqv '^\s*(--.*)?$'` counts the ▲/●/│ notice lines as object-level drift and nothing reports the notice outside the raw/objects files. B, C ADP-only and D pass (pin unchanged behaviour). CI red run: see the next entry line.
- **Assumptions:** [Certain] the CLI writes the notice to stdout (it landed in schema-diff.sql). [Likely] the builder keeps the filter in the same step after the diff line; a helper script under `scripts/` also works (symlinked).
- **Next:** builder: regression.yml drift filter only (single step, CI change).

#### orchestrator · R2 red recorded · 2026-12-17
- Red run **50060105854** (c41e0e4, ci dispatched on the branch before the PR existed), `unit` job 154328473412: only `regression-wiring.test.sh` case 37 fails — 7 checks (A notice-only: exit 0 / "matches migrations" / no "SCHEMA DRIFT" / notice reported to evidence; C notice + ALTER DEFAULT PRIVILEGES: exit 0 / matches / no SCHEMA DRIFT), because the filter counts the CLI ▲/●/│ lines as object drift. Cases 1–36 pass. Next: builder, regression.yml drift filter only.

### 2026-12-17 · builder · R2
- **Read:** CLAUDE.md, architecture.md, this plan (tester R2 handoff, red run 50060105854), regression.yml step "(a) Migration drift", regression-wiring.test.sh case 37.
- **Produced:** `.github/workflows/regression.yml` drift step only: after the existing ALTER DEFAULT PRIVILEGES split, lines whose first non-space character is a Supabase CLI decoration (`▲ ● │ ◇ ◆ └ ┌`, regex alternation so it works in any locale) are written to new evidence file `test-results/schema-diff-notices.txt` and excluded from the drift decision; every remaining non-blank, non-`--` line is still `SCHEMA DRIFT` (exit 1, `schema-diff-objects.sql` printed) as before. The filtered text is held in a variable (no pipe into `grep -q`, so no SIGPIPE/pipefail false negative). ADP handling, other steps and files unchanged.
- **State:** local `bash scripts/tests/regression-wiring.test.sh` all cases pass (1–37; also under `LC_ALL=C`); `pnpm lint` and `pnpm typecheck` clean. CI result: see the PR.
- **Assumptions:** [Likely] the set beyond the fixture's ▲ ● │ (◇ ◆ └ ┌, the CLI's other clack decorations) matches the orchestrator's contract; none can start SQL. [Certain] no test path edited.
- **Next:** verifier (script/CI checklist) on the PR's green `ci` run.

### 2026-12-18 · planner · close-out
- **Read:** this plan, roadmap.md, orchestrator brief.
- **Produced:** R1–R3 ticked. Merged #127 (main 0ed747c, owner OK 17 Dec) after the owner turned on Vercel Deployment Protection on the staging project; web re-deploy 50124974277; staging regression **50125748631** green (214 passed / 0 failed / 224 skipped; skips = service-key and dev-only cases, incl. UX-AC-19 N with its fresh-environment reason).
- **State:** done. Evidence summarised in `sdlc/releases/R1.md`.
- **Assumptions:** [Likely] counts and run ids as relayed by the orchestrator; the verifier PASS for R2 was recorded in chat.
- **Next:** none in this item.

