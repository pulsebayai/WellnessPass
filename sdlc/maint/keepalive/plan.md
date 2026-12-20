# Plan: maint keepalive (free-plan pause prevention for dev and staging)
Status: approved (owner chat 20 Dec 2026 14:57 IST) · Base: main 1473c2f

## Why
Supabase pauses Free Plan projects with too little user database activity over 7 days. Dev gets the daily nightly; staging is touched only by deploys and regression dispatches (last 18 Dec), so it could pause around 25 Dec. Owner: stay on the free plan until the pilot completes and customers pay; add a keep-alive job.

## Design
- New workflow `.github/workflows/keepalive.yml`: `schedule` every 3 days (cron, minute not :00) + `workflow_dispatch`.
- One job per target, a matrix over exactly `dev` and `staging` (never `prod`; prod is on the Pro org and cannot pause), each with `environment: <target>` so it reads that environment's **variables** `SUPABASE_URL` and `SUPABASE_ANON_KEY` (public key; no secret, no service key, no DB URL).
- The call: `POST <SUPABASE_URL>/rest/v1/rpc/tv_settings` with header `apikey: <SUPABASE_ANON_KEY>` and `Content-Type: application/json`, body `{}` — the TV's own anon read (D-60), read-only, no personal data. Accept only HTTP 200 with an integer body in 1000–30000; otherwise the step fails (visible in Actions). curl with `--fail-with-body`, a 20 s max time, at most 2 retries; print only the target name, HTTP status and the integer (never the key or the URL's full response headers).
- `permissions: {}` (no GitHub token scopes), `concurrency` per workflow, runs on `ubuntu-latest`, no checkout needed.
- Log volume: 2 API log lines every 3 days.

## Files that change
- `.github/workflows/keepalive.yml` (new; builder; CI change, single step)
- `scripts/tests/keepalive-wiring.test.sh` (new; tester) pinning the design above (targets exactly dev+staging, never prod; only `vars.SUPABASE_URL` / `vars.SUPABASE_ANON_KEY`, no `secrets.` reference; rpc/tv_settings POST only; cron not at minute 0 and ≤ 3-day interval; permissions empty; key never echoed)
- `scripts/tests/run.sh` only if new test files must be registered (tester)
- this plan

## Steps
- [ ] K1 tester: wiring test (red: workflow missing).
- [ ] K2 builder: keepalive.yml.
- [ ] K3 verifier (script/CI checklist: target guard, no secret in logs), then owner OK; after merge one `workflow_dispatch` run as proof (Claude tells the owner first).

## Session log

### 2026-12-20 — Tester (K1)
- **Read:** CLAUDE.md, architecture.md, this plan, `scripts/tests/regression-wiring.test.sh`, `android-e2e-wiring.test.sh`, `scripts/tests/run.sh`.
- **Produced:** `scripts/tests/keepalive-wiring.test.sh` (new; picked up by `run.sh`'s `*.test.sh` glob, so `run.sh` is unchanged). Cases 1–9 static (plain grep/awk like the other wiring tests): file exists; triggers exactly `schedule` + `workflow_dispatch` (no inputs); one cron, minute 1–59, single hour, day-of-month `*` or `*/1..3`, month/day-of-week `*`; every job `environment:` = its target (literal or `${{ matrix.<k> }}`), union exactly {dev, staging}, no prod/production, no `inputs.`, `runs-on: ubuntu-latest`; only `vars.SUPABASE_URL` + `vars.SUPABASE_ANON_KEY` (both, inside jobs only), no `secrets.`, no `github.token`/`GITHUB_TOKEN`; `permissions: {}` at workflow level (any other `permissions:` also `{}`), `concurrency:` present; no `uses:` at all; one `curl` per job and no other network tool; no failure swallowing; no `set -x`/xtrace/printenv/debug, key named only on the curl line, never in echo/printf/cat/tee, no curl `-v/-i/-k/--trace`. Case 10 behavioural: a fake `curl` (records argv, never networks) first on PATH, the curl step run as GitHub does (`bash --noprofile --norc -eo pipefail`) per target with test values (URL `https://keepalive-test.invalid`, key `test-anon-key-NOT-REAL-9c1e`): exactly one POST to `<SUPABASE_URL>/rest/v1/rpc/tv_settings`, headers exactly `apikey: <key>` + `Content-Type: application/json`, body `{}`, `--fail-with-body`, max time 1–20 s, `--retry` 1–2; passes only for 200 + integer 1000–30000 (bounds inclusive); fails for 999, 30001, 0, -2000, 2000.5, abc, empty, `[2000]`, a JSON object, `"2000"`, two lines, HTTP 201/204/301/401/404/500/503 and curl errors 6/7/28/35; ≤ 1 curl call per run; the key value never in output, `$GITHUB_STEP_SUMMARY`, `$GITHUB_OUTPUT`, `$GITHUB_ENV`; output shows the status and the integer.
- **State:** red locally for the expected reason only: `FAIL keepalive workflow exists — …/.github/workflows/keepalive.yml not found`; the rest of `bash scripts/tests/run.sh fast` passes (node:test 154/154). CI red run: see the next entry.
- **Assumptions:** [Certain] the builder may use a matrix or one job per target; both are accepted. [Likely] parser conventions the builder must follow (as in the other workflows): jobs at 2 spaces, steps as `      - ` (6 spaces), `run: |` block or one-line `run:`, `env:` in block form, `${{ }}` in the curl step only `vars.SUPABASE_URL`, `vars.SUPABASE_ANON_KEY`, `matrix.*`, `env.*`. [Likely] "no actions" is pinned as no `uses:` at all (plan: no checkout, curl only). [Uncertain] staging and prod moved to publishable keys (D-67); the test pins the plan's `vars.SUPABASE_ANON_KEY` name — the owner should confirm that variable still holds a key accepted by staging (regression.yml reads the same variable).
- **Next:** builder K2 writes `.github/workflows/keepalive.yml` (no testIDs needed).

### 2026-12-20 — Tester (K1, red confirmed)
- **CI red run:** 50608542406 (PR #135 draft, commit 48c1bee), job `unit` (156159450656) failure.
- **Failing test:** `scripts/tests/keepalive-wiring.test.sh` case 1 `keepalive workflow exists` — reason: `.github/workflows/keepalive.yml not found` (expected; the workflow is K2). Only failure in the job: domain 2384 passed, web 1771, mobile 592, node:test scripts 154/154, every other `*.test.sh` ok.
- **Next:** builder K2.

### 2026-12-20 — Builder (K2) — Blocked - needs tester
- **Read:** CLAUDE.md, architecture.md, this plan (Design, tester handoffs), `scripts/tests/keepalive-wiring.test.sh`, `regression.yml` (layout).
- **Produced:** `.github/workflows/keepalive.yml` (new): `schedule` `23 4 */3 * *` + `workflow_dispatch` (no inputs); `permissions: {}`; `concurrency` group `keepalive`; one job `ping`, matrix `target: [dev, staging]`, `environment: ${{ matrix.target }}`, `runs-on: ubuntu-latest`, timeout 5 min; env `TARGET`, `vars.SUPABASE_URL`, `vars.SUPABASE_ANON_KEY` only; no `uses:`; one curl step (`-sS -X POST --fail-with-body --max-time 20 --retry 2`, body to `$RUNNER_TEMP`, `-w '%{http_code}'`, headers `apikey` + `Content-Type: application/json`, `--data '{}'`); passes only on HTTP 200 + integer 1000–30000; prints target, status and the integer, never the key or headers. Nothing else changed.
- **State:** Blocked - needs tester. `keepalive-wiring.test.sh` cases 1–9 pass (30 ok), but case 10 aborts on a test bug before running any behaviour check: line 260 `local job="$1" target="$2" ... pre="$TMP/$job-$target"` expands `$job` before `local` assigns it, so `set -u` stops the script with `job: unbound variable` on any bash (checked on 5.2.21). With a scratch copy outside the repo where only `pre` is set on a separate `local` line after the others, all 154 checks pass against this workflow (`keepalive-wiring: all cases pass`). The test file is untouched. K2 is not ticked.
- **Assumptions:** [Certain] the failure is in the test, not the workflow (the same abort happens before the workflow's script is read). [Likely] the same fix (assign `pre` after `job`/`target`) is all case 10 needs.
- **Next:** tester fixes line 260 of `scripts/tests/keepalive-wiring.test.sh` (`test:` commit); then the verifier runs K3 on the green run.

### 2026-12-20 — Tester (K1 fix: run_case unbound variable)
- **Read:** this plan (builder K2 handoff), `scripts/tests/keepalive-wiring.test.sh`, `.github/workflows/keepalive.yml` (e2cf0d0).
- **Produced:** `scripts/tests/keepalive-wiring.test.sh` `run_case`: `pre="$TMP/$job-$target"` moved to its own `local` line after the others. Cause confirmed: bash expands every word of a `local` line before assigning any, so `$job` was unset under `set -u` (`job: unbound variable`, CI run 50609460776 `unit`). The K1 red run did not reach case 10 (the script stops when the workflow file is missing), so the bug was latent. No check changed, added or removed.
- **State:** locally against e2cf0d0: `keepalive-wiring: all cases pass` (154 ok, exit 0); `bash scripts/tests/run.sh fast` exit 0 (node:test 154/154). Still fails closed on bad copies (temp dir, passed as the script's argument): `[dev, prod]` matrix → 2 FAIL (targets, prod word); `secrets.SUPABASE_ANON_KEY` → 15 FAIL; curl `-v` → 1 FAIL; upper bound 40000 → FAIL `body 30001 fails` (dev, staging); `exit 0` on errors → 44 FAIL. CI run: see the caller's report.
- **Assumptions:** [Certain] the fix changes only variable scoping, not what is checked.
- **Next:** verifier K3 on the green run of this commit.
