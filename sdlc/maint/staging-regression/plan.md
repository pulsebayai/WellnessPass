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
- [ ] R1 tester: audit-log UX-AC-19 skip guard (count rows first; `test.skip(count < 51, 'hosted: E2E Center has <51 audit entries (fresh environment)')`), no other assertion changed. Proof: green PR CI (local case unaffected).
- [ ] R2 tester: regression-wiring cases for the drift filter (red: current filter treats notice lines as drift). Builder: regression.yml filter only. Verifier: script/CI checklist.
- [ ] R3 merge (owner OK), then staging regression re-run (after owner turns Vercel protection on).

## Session log

### 2026-12-17 · tester · R1 (owner-approved test change, 17 Dec)
- **Read:** CLAUDE.md, architecture.md, this plan, staging run 50051645023 (job 154299318742).
- **Produced:** `apps/web/e2e/audit-log.spec.ts` UX-AC-19 (N, read-only): after the E2E Center intro is visible, waits for the first page (an `audit-entry` or the `audit-empty` state), then `test.skip(firstPageCount < 50 || !hasOlder, 'hosted: E2E Center has fewer than 51 audit entries (fresh environment, e.g. new staging); paging is covered by UX-AC-19 (L)')`. Every existing assertion unchanged (still `toHaveCount(50)`, Newer absent, Older → Newer round trip, focus on h1); with ≥ 51 entries (dev) the test runs as before. Local stack still skips earlier (`test.skip(LOCAL…)`).
- **State:** lint and typecheck clean. Not red-first (a precondition guard, not a behaviour test); proof = green PR CI `web e2e` (local skip unchanged) and the staging re-run (R3) showing the case skipped with that reason.
- **Assumptions:** [Certain] the first page is server-rendered complete, so the count read after the first entry is visible is stable. [Likely] exactly 50 entries (no Older link) is also "fewer than 51" and skips instead of failing at the Older click.
- **Next:** R2 tester.
