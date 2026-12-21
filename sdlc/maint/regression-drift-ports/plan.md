# Maint: regression-drift-ports

Owner OK: 21 Dec 2026 11:31 IST ("yes please" to the proposed one-line fix PR).

## Problem
Scheduled nightly 50701136712 (main e65a345, 21 Dec) failed only step (a) "Migration drift". Migration history was
in sync; `supabase db diff --remote` could not start its local shadow database:
`failed to bind host port 0.0.0.0:54320/tcp: address already in use`. The step ran after ~75 min of hosted test
traffic on the same runner. Same class as CI #24 (02 plan): an outbound socket took a port in the stack range
54320-54329. `ci.yml` and `android-e2e.yml` already keep ephemeral ports below 54000; regression.yml's `suite` job
did not. [Likely] root cause; not proven which process held 54320.

Not caused by this: the 19 and 20 Dec nightly failures (single-shot HTTP gates T12/T14, open owner question on
confirm-on-breach).

## Steps
- [x] R1 (tester): case 38 in `scripts/tests/regression-wiring.test.sh`: suite job has exactly one
      `sudo sysctl -qw net.ipv4.ip_local_port_range="32768 54000"` step, before the first `pnpm install` and before
      the drift step, no `if:`, no swallowed failure. Red locally: only case 38 fails.
- [x] R2 (builder): add that step to regression.yml right after `actions/checkout@v4`.
- [x] R3: full green CI on the last commit; merge with owner OK (not while a regression run is in flight; avoid
      02:15-03:45 and 14:10-15:30 IST).
- [x] R4: post-merge proof: a `regression.yml` dispatch on main (dev) or the next nightly shows step (a) green
      with `db diff` run (schema-diff.sql in the evidence).

## Session log
- 21 Dec 11:3x IST: R1 written; local run: cases 1-37 pass, case 38 fails (5 checks, step missing).
- R1 red in CI: run 50739809954, job `unit` 156572231270: `regression-wiring.test.sh` FAILED on case 38 only
  (5 checks, reason: no sysctl step in the suite job); no other scripts test failed.
- R2 (builder): step "Keep ephemeral ports below 54000 (#24)" after `actions/checkout@v4` in job `suite`.
- R2/R3: full green CI on af8504e, run 50740325301 (11 jobs). Same author wrote R1 and R2 in one session (no separate
  verifier pass; noted to the owner).
- R3: merged #136 with owner OK, 21 Dec 12:04 IST, main 9a253d1 (merge commit); dev deploy 50744098100 green.
- R4: dev dispatch 50744625378 on main 9a253d1: both jobs green; step "Keep ephemeral ports below 54000 (#24)" ran
  first; step (a) ran `db diff --remote` with no bind error: "migration history in sync", "live public+private schema
  matches migrations". Posted `not counted` (21 Dec UTC already counted by nightly 50701136712). Closed.
