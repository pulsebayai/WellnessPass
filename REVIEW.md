# Review rules (humans, sdlc-reviewer, and @claude on PRs)
Make three passes. Rank each finding **Important** or **Nit**, with file:line and a suggested fix. Skip what CI already enforces (lint, types, formatting).

1. **Bugs:** logic errors, edge cases (empty, zero credits, duplicate taps, concurrent staff actions, network loss), regressions against existing tests and flows.
2. **Security:** authorization gaps (every query scoped by RLS to the user's center), service-role key never in client code, secrets or PINs in code/logs/Sentry, injection, PII on the TV board, rate limits on auth.
3. **Compliance:** matches spec.md ACs, plan.md "Files that change", architecture.md rules (ledger append-only, debit at order acceptance, center isolation, idempotency). No out-of-scope refactors. **No test weakened, skipped or deleted.** Commit prefixes match the files touched (build: never touches test paths).

Wellness Pass specifics: never UPDATE/DELETE ledger rows; balance only from SUM(ledger); real phone numbers or names never in fixtures or screenshots.
