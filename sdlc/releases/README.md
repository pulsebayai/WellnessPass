# Releases
Every release (R1 …) follows the Release & regression policy in `sdlc/product/architecture.md`. One record per release (`<Rn>.md`) plus copied evidence in `<Rn>/evidence/` (kept in git, so it outlives the 30-day artifact retention).

## Procedure (Stage 5b, on main)
1. Confirm scope (features shipped on main) and that `ci` on main is green. Note SHA + run URL.
2. Deploy main to **staging**: Actions → `deploy` → target `staging`, mobile ✓ (installable staging APK).
3. Run Actions → `regression` → target `staging`. It must pass. Download `regression-evidence-staging`.
4. Owner runs the manual checklist on staging (web + a real Android phone with the staging APK).
5. Write `sdlc/releases/<Rn>.md` from the template; copy `summary.md`, JUnit XML and drift/timing files into `sdlc/releases/<Rn>/evidence/`. Commit via PR.
6. **Owner sign-off in chat.** Only then: Actions → `deploy` → target `prod` (GitHub `prod` environment requires the owner's approval; the local production-gate hook blocks CLI prod deploys).
7. Actions → `regression` → target `prod` (**smoke only**). Append its summary to the record.
   - Pass → mark the release `released` in roadmap.md.
   - Fail → roll back (redeploy previous Vercel deployment; `eas update --channel production` republish of the previous update group; DB: forward-fix migration, never down-scripts on prod), record the incident here, add a roadmap item.

## Record template
```markdown
# Release Rn — <name>
Date: · Commit: <sha> · Features: · Approved by: <name, date>
## Automated regression
| Suite | Env | Run | Passed | Failed | Skipped |
## Acceptance criteria covered (new in this release)
| Feature | AC | Test | Result |
## Manual checklist (staging)
- [ ] Sign in/out (web + Android APK)  - [ ] Key screens vs design  - [ ] One real end-to-end path  - [ ] No console/CSP errors  - [ ] Mobile width check
## Prod smoke (after deploy)
| Suite | Run | Passed | Failed |
## Known issues / waivers
```
