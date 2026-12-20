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
