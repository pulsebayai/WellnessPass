# Maint: android-e2e speed + test pitfall checks
Branch `maint/android-e2e-speed` (from main b96706d) · Owner approved 10 Dec 2026 19:41 IST · Architect design 10 Dec · Status: design, awaiting orchestrator/owner confirmation of §9 (architecture line) and §8 (tester agent file)

## 1. Context
- `android-e2e.yml` run 48539401763: ~45 min total. "Build release APK (E2E variant)" 20.1 min (local `expo prebuild` + `gradlew assembleRelease`, `WP_E2E=1`, `EXPO_PUBLIC_WP_SCAN_HOOK=1`, D-50), "Run Maestro on emulator" 14.8 min, setup ~5–10 min. The APK is rebuilt on every run even when no app input changed (most 05/06 PRs change SQL, web or flows only).
- Run 48549982651 attempt 1 failed on a corrupt NDK 27.1 download inside Gradle.
- Iterating on one Maestro flow costs a full 45 min run.
- Recurring test-writing mistakes (un-awaited RNTL `unmount()`, Maestro `${}` next to regex `{n}`, `JSON.stringify(toJSON())` on trees with cycles) cost CI rounds in 04/05.

## 2. Owner decision (10 Dec 19:41)
1. Reuse the E2E-variant APK when the app has not changed, keyed on a fingerprint of the mobile app inputs; fail closed; never reuse a non-E2E APK; job still exits with Maestro's code (D-52); #44 diagnostics unchanged. Plus Gradle and Android SDK/NDK caching.
2. `workflow_dispatch` input to run only named flows; label runs and nightly always run all; the summary marks a subset so it never counts as a full run.
3. Cheap static pitfall checks in the `ci` unit job (`pnpm test:unit` → `scripts/tests/run.sh fast`), tests-first with fixtures.
4. A "known pitfalls" checklist in `.claude/agents/sdlc-tester.md`.

## 3. Hard constraints from existing tests (no contract change needed if kept)
Checked every test that reads `android-e2e.yml` or the run script. The design below keeps all of them green **without editing any existing test**:

| Existing test | What it asserts that this change touches | How the design keeps it |
|---|---|---|
| `scripts/tests/regression-wiring.test.sh` case 12 | In `android-e2e.yml`: job key stays `maestro`; it runs `supabase start` in exactly **one** step; exactly **one** step matches `cron\.(alter_job\|unschedule\|job)\|jobname like`, and it is the step **right after** the start step; that step's text unchanged (one psql to 127.0.0.1:54322, no `${{ }}`, no `if:`, no `\|\| true`). | Only one job; no new step between "Start local Supabase" and "Disable wp-* cron jobs"; no new step or comment (comments between steps are parsed into the preceding step block) containing `supabase start`, `cron.` or `jobname like`. |
| `regression-wiring.test.sh` (after case 12) | `regression.yml` job `android` has the exact line `    uses: ./.github/workflows/android-e2e.yml`. | `regression.yml` not edited. |
| `scripts/tests/eas-scan-hook.test.sh` case 2 | `EXPO_PUBLIC_WP_SCAN_HOOK` appears on exactly **one** non-`#` line across `.github/**`, `scripts/ci/**`, both `package.json`, tracked `.env*`: in the env of the single step named exactly `Build release APK (E2E variant)`, next to `WP_E2E: '1'`; no `--profile e2e`. | The variable is **never named** in new scripts under `scripts/ci/` (note: `//` comments in `.ts` files count, only `#`-first lines are skipped), nor in new workflow lines or summaries. The fingerprint covers it by hashing the whole workflow file (§4.2). Step name and env unchanged; only `id:` and `if:` are added to it. |
| `scripts/tests/android-e2e-wiring.test.sh` cases 1–7, 11–13 | Run script `scripts/ci/android-e2e-run.sh` structure (readiness, logcat, guard, `adb install` path, `exit "$rc"`). | `android-e2e-run.sh` is **not changed**. The restored APK is copied to the path it installs from (`apps/mobile/android/app/build/outputs/apk/release/app-release.apk`). |
| same, case 8 | Emulator step uses `reactivecircus/android-emulator-runner` with `script: bash scripts/ci/android-e2e-run.sh`, no `ram-size`. | Emulator step unchanged. |
| same, case 10 | `maestro test apps/mobile/.maestro \` and its argument lines verbatim. | Subset selection prunes flow files on the runner before the emulator step (§5); the Maestro command is untouched. |
| same, case 14 | 16 flows in the repo each settle before launch. | No flow file edited; pruning happens only in the runner's checkout. |

**Answer to the orchestrator's question:** `regression-wiring.test.sh` asserts (a) the `maestro` job's single `supabase start` step, (b) exactly one `wp-*` cron switch-off step directly after it with fixed content, and (c) the `uses:` line in `regression.yml`. The change touches none of them if §4–§5 are followed, so **no existing-test contract change and no owner OK for one is needed**. Same for `eas-scan-hook.test.sh` and `android-e2e-wiring.test.sh`. If the builder finds any of them must change, that is `Blocked - needs architect` (contract change → owner), never a test edit.

## 4. Item 1 — APK reuse, Gradle and NDK caching

### 4.1 New step order in job `maestro` (all other steps keep their text)
1. checkout · setup-cli · **Start local Supabase** · **Disable wp-* cron jobs** (unchanged, adjacent)
2. pnpm · setup-node · setup-java (unchanged; setup-java must stay before the fingerprint)
3. `gradle/actions/setup-gradle@v4` is **moved** to step 9 (after the APK restore, so a cache hit skips it); its inputs stay as today (read-only on non-default branches is its default; the nightly on main writes).
4. `pnpm install --frozen-lockfile` · Export local keys · Serve functions · `node scripts/seed-fixtures.ts` (unchanged)
5. **NEW `Fingerprint E2E APK inputs`** (`id: fp`): `run: bash scripts/ci/android-e2e-fingerprint.sh`. No `env:` block, no `${{ }}` in `run:`.
6. **NEW `Restore E2E APK`** (`id: apk`): `uses: actions/cache/restore@v4`, `with: { path: .e2e-apk, key: ${{ steps.fp.outputs.key }} }`, `if: steps.fp.outputs.cacheable == 'true'`. **No `restore-keys`** (exact match only), no `fail-on-cache-miss`, no `lookup-only`.
7. **NEW `Restore Android NDK`** (`id: ndk`): `uses: actions/cache/restore@v4`, `if: steps.apk.outputs.cache-hit != 'true' && steps.fp.outputs.ndk != 'unknown'`, `path: /usr/local/lib/android/sdk/ndk/${{ steps.fp.outputs.ndk }}`, `key: android-ndk-${{ steps.fp.outputs.ndk }}-${{ runner.os }}-${{ runner.arch }}`, no `restore-keys`.
8. **NEW `Install Android NDK (verified)`**: `if:` same as 7; `run: bash scripts/ci/android-e2e-apk.sh ndk "${NDK_VERSION}"` with `env: { NDK_VERSION: ${{ steps.fp.outputs.ndk }} }`. Behaviour in §4.4.
9. `gradle/actions/setup-gradle@v4` with `if: steps.apk.outputs.cache-hit != 'true'` (moved here).
10. **`Build release APK (E2E variant)`** — same name, same `working-directory`, same `env:` block (`WP_E2E`, `EXPO_PUBLIC_WP_SCAN_HOOK`, `EXPO_PUBLIC_SUPABASE_URL`, `NODE_ENV`, `SENTRY_DISABLE_AUTO_UPLOAD`, values unchanged); **adds** `id: build` and `if: steps.apk.outputs.cache-hit != 'true'`; `run:` becomes:
    ```
    npx expo prebuild -p android --no-install --clean
    cd android && ./gradlew assembleRelease --no-daemon --build-cache -q
    ```
    (only change: `--build-cache`, so setup-gradle's cached task outputs are reused on a cold APK build; Gradle's build cache is content-keyed.)
11. **NEW `Verify E2E APK`** (`id: verify`, always runs, no `if:`): `run: bash scripts/ci/android-e2e-apk.sh verify --hit "${APK_HIT}"` with `env: { APK_HIT: ${{ steps.apk.outputs.cache-hit == 'true' }} }`. Behaviour in §4.3. Any failure fails the job before the emulator starts.
12. **NEW `Save E2E APK`**: `uses: actions/cache/save@v4`, `if: steps.fp.outputs.cacheable == 'true' && steps.apk.outputs.cache-hit != 'true' && steps.build.outcome == 'success' && steps.verify.outcome == 'success'`, `with: { path: .e2e-apk, key: ${{ steps.fp.outputs.key }} }`, `continue-on-error: true` (a parallel run that reserved the same key first is harmless).
13. **NEW `Save Android NDK`**: `uses: actions/cache/save@v4`, `if: github.ref == 'refs/heads/main' && steps.fp.outputs.ndk != 'unknown' && steps.ndk.outputs.cache-hit != 'true' && steps.build.outcome == 'success'`, same path/key as 7, `continue-on-error: true`. Saved only after a successful Gradle build and only from main (PRs read it; keeps the 10 GB cache budget for main's copy).
14. **NEW `Select Maestro flows`** (§5) · Install Maestro · Enable KVM · **Run Maestro on emulator** (unchanged) · `if: failure()` functions log (unchanged) · upload-artifact (`name:` changes per §5 only).

### 4.2 Fingerprint — `scripts/ci/android-e2e-fingerprint.sh` (new, builder)
Usage: `bash scripts/ci/android-e2e-fingerprint.sh [--out-dir <dir>]` (default `.e2e-apk-fp`). Bash, `set -euo pipefail`, `LC_ALL=C`, run from the repo root (it `cd`s to `git rev-parse --show-toplevel`).

Manifest `<out-dir>/manifest.txt`, lines in this order, each section sorted with `LC_ALL=C sort`:
```
wp-e2e-apk-fingerprint v1
file <mode> <blob-sha> <path>         one per tracked input file (git ls-files -s)
env <NAME> sha256:<hex>               one per build-relevant env var present (value hashed, never printed)
tool node <node -p process.version>
tool java <first line of `java -version 2>&1`>
tool ndk <version from RN's libs.versions.toml, or "unknown">
tool image <$ImageOS, or "local">
```
- **File inputs** = `git ls-files -s` over these pathspecs:
  `apps/mobile` · `packages` · `package.json` · `pnpm-lock.yaml` · `pnpm-workspace.yaml` · `.nvmrc` · `.npmrc` · `tsconfig.base.json` · `patches` · `.github/workflows/android-e2e.yml` · `scripts/ci/android-e2e-fingerprint.sh`
  (missing pathspecs are fine; `git ls-files` lists only what is tracked).
  **Excluded** (`:(exclude,glob)`), and only these: `apps/mobile/.maestro/**`, `apps/mobile/**/*.test.ts`, `apps/mobile/**/*.test.tsx`, `packages/**/*.test.ts`, `packages/**/*.test.tsx`, `**/__fixtures__/**`, `**/test-utils/**`.
  **Re-included** (second `git ls-files -s` call, union with `sort -u`): `apps/mobile/src/app/**` in full, because Expo Router's route context would bundle any file there (eas-scan-hook case 3 forbids test files there today; the fingerprint must not rely on that).
  The whole workflow file is an input on purpose: it holds the literal build env (`WP_E2E`, the scan-hook flag, `EXPO_PUBLIC_SUPABASE_URL`, `NODE_ENV`, `SENTRY_DISABLE_AUTO_UPLOAD`) and the prebuild/Gradle commands. Cost: any edit to `android-e2e.yml` forces one rebuild.
- **Env inputs** = every variable in the step's environment whose name matches `^(EXPO_[A-Z0-9_]*|WP_[A-Z0-9_]*|SENTRY_[A-Z0-9_]*|EAS_[A-Z0-9_]*|NODE_ENV)$`, as `env <NAME> sha256:<sha256 of the value>`. At step 5 this catches `EXPO_PUBLIC_SUPABASE_ANON_KEY` exported to `GITHUB_ENV` by "Export local keys" (the bundle inlines it) and any future job-level variable. Values are never printed; only names and hashes go to the manifest.
- **NDK version**: read `ndkVersion = "<x>"` from `apps/mobile/node_modules/react-native/gradle/libs.versions.toml` (Likely location for RN 0.88; it is determined by the lockfile, which is already an input). Not found → `unknown`, a `::warning title=e2e apk::NDK version not found; NDK pre-install skipped` and steps 7, 8, 13 skip (Gradle downloads it as today). It must match `^[0-9]+(\.[0-9]+){2}$` or it is `unknown`.
- **Fail closed — not cacheable** (`cacheable=false`, a `::notice` with the reason, exit 0, the job builds and saves nothing): any tracked input is modified or any **untracked, non-ignored** file exists under the input pathspecs (`git status --porcelain --untracked-files=all -- <pathspecs>` non-empty); `git` or `java` or `node` missing; `apps/mobile/package.json` has a `workspace:` dependency whose package directory is not under `packages/` (new workspace input not covered).
- Output: `key=wp-e2e-apk-v1-<sha256 of manifest.txt>`, `cacheable=true|false`, `ndk=<version|unknown>` appended to `$GITHUB_OUTPUT` (when set) and printed to stdout; a `$GITHUB_STEP_SUMMARY` line `E2E APK fingerprint: <key> (<n> files, <m> env)`. Exit 2 on a usage error only.
- The key prefix `wp-e2e-apk-` is the E2E-variant namespace: nothing else in any workflow writes a cache with that prefix (tested, §7 S3).

### 4.3 Verify / NDK helper — `scripts/ci/android-e2e-apk.sh` (new, builder)
Constants: `APK=apps/mobile/android/app/build/outputs/apk/release/app-release.apk` (the path `android-e2e-run.sh` installs), `STORE=.e2e-apk`, `FP=.e2e-apk-fp/manifest.txt`.

`verify --hit true|false` (exit 0 = good, 1 = refuse; prints one `::error title=e2e apk::<reason>` on refusal):
- **hit=true:** require `$STORE/app-release.apk`, `$STORE/manifest.txt`, `$STORE/apk.sha256`; `cmp -s $STORE/manifest.txt $FP` (the cached APK's own manifest equals this run's, byte for byte — protects against any key mix-up); `sha256sum` of the stored APK equals `apk.sha256`; E2E marker check (below) on the stored APK; then `mkdir -p` the `$APK` directory and copy the stored APK there.
- **hit=false:** require `$APK` (built by step 10); E2E marker check on it; then `rm -rf $STORE; mkdir $STORE`, copy APK, `cp $FP $STORE/manifest.txt`, write `apk.sha256`.
- **E2E marker check** (never reuse or install a non-E2E APK): `unzip -p <apk> assets/index.android.bundle | grep -aqF 'e2e-scan'`. The E2E-variant bundle keeps the route key `./e2e-scan.tsx` (proven for the JS export by eas-scan-hook case 4); Hermes keeps string literals readable in its string table (Likely; T2 proves it on the cold run — if the marker is not found in a genuine E2E build, the builder stops with `Blocked - needs architect`, no workaround).
- Summary line: `E2E APK: cache hit (<key>)` or `E2E APK: built and stored (<key>)`, or on `cacheable=false` `E2E APK: built, not cached (<reason>)`.

`ndk <version>` (step 8): if `$ANDROID_HOME/ndk/<v>/source.properties` has `Pkg.Revision = <v>` and `ndk-build` is executable → done. Else `rm -rf` the dir, `yes | "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" --install "ndk;<v>"`, re-check; on failure `rm -rf` and try **once** more; second failure exits 1 (the job fails with `::error title=e2e apk::NDK <v> install failed twice`). This is a download retry, not a test retry (D-52 untouched). The verified directory is what step 13 saves, so a corrupt NDK is never cached.

None of the three new scripts may contain the scan-hook variable name anywhere, comments included (eas-scan-hook case 2 scans `scripts/ci/**`).

### 4.4 Rules that must hold (verifier checks)
- Reuse only on an exact key match **and** byte-equal manifest **and** E2E marker. No `restore-keys` anywhere in `android-e2e.yml`.
- Nothing is saved unless the APK was built in this run and verified. The cache never holds a non-E2E APK (the only writer is step 12 after step 11, in the only workflow that builds the E2E variant).
- Scope: Actions caches are per ref; PR runs read main's and their own; the nightly (main) seeds main's. A fork PR cannot write main's cache.
- `android-e2e-run.sh` unchanged → still `exit "$rc"`; the job outcome is Maestro's unless an earlier setup step fails (as today).
- **Recovery from a bad cache entry (reviewer T4 N-5):** if a cache hit fails verification (manifest or marker), every run with that key fails closed until the entry is deleted: `gh cache delete <key>` (or REST `DELETE /repos/{owner}/{repo}/actions/caches?key=<key>`). Only the owner or the orchestrator runs this, and only after reading why verification failed (a mismatch may mean the cache was tampered with or the fingerprint missed an input, R4).

## 5. Item 2 — run named flows (`workflow_dispatch` only)
- `on.workflow_dispatch.inputs.flows`: `{ description: 'Comma list of flow names (apps/mobile/.maestro/<name>.yaml); empty = all', type: string, required: false, default: '' }`. **Not** added to `workflow_call` (so `regression.yml` can never pass it).
- **NEW step `Select Maestro flows`** (`id: flows`), after `Verify E2E APK`/saves and before `Install Maestro`: `run: bash scripts/ci/android-e2e-flows.sh` with
  `env: { WP_FLOWS: ${{ github.event_name == 'workflow_dispatch' && inputs.flows || '' }} }`.
  The input reaches the shell **only through `env:`**, never interpolated into `run:` (script injection). Use `inputs.flows`, never `github.event.inputs.*` (in a called workflow that is the caller's dispatch payload).
- `scripts/ci/android-e2e-flows.sh` (new, builder): dir `apps/mobile/.maestro`. Flow set = top-level `*.yaml` minus `config.yaml` (16 today; `config.yaml` selects `"*.yaml"`, so removing files is how Maestro runs a subset).
  - `WP_FLOWS` empty/whitespace → change nothing; output `scope=full`; summary `### Android e2e scope: FULL (all <N> flows)`.
  - Else split on `,`, trim spaces; each name must match `^[a-z0-9][a-z0-9-]*$`, must not be `config`, must exist as `<dir>/<name>.yaml`; empty items, length > 1000, anything else → `::error title=flows::<reason>`, exit 2, **nothing deleted**. Duplicates collapse.
  - Valid → delete every other top-level flow yaml (never `config.yaml`, never `scripts/`); output `scope=subset`; summary `### Android e2e scope: SUBSET – NOT a full run (<k> of <N> flows: <names>). Does not count for a PR, nightly or release.`; plus `::warning title=Android e2e subset::<k> of <N> flows`.
  - Runs after the fingerprint (pruning would otherwise make the inputs dirty; `.maestro` is excluded anyway).
- Artifact: `name: results-android-e2e${{ steps.flows.outputs.scope == 'subset' && '-SUBSET' || '' }}` so a subset can never be cited as `results-android-e2e`. If step `flows` itself failed, the artifact still uploads (`if: always()`) under the full name but the run is red.
- PR label runs: `github.event_name == 'pull_request'` → `WP_FLOWS` empty → full. Nightly (`workflow_call` from `regression.yml`, scheduled or dispatched) → `inputs.flows` undefined → full.

## 6. Item 3 — static pitfall checks (tester-owned, no builder work)
New file `scripts/tests/test-pitfalls.test.ts` (node:test; auto-run by `run.sh` fast and all modes, so `pnpm test:unit` in the `ci` unit job runs it; no `run.sh` change). Each check is a pure function `scan(text, path) → findings[]` used twice: on fixtures (must find exactly the planted lines) and on the real tree (must find none, or ≤ baseline for (c)). Fixtures under `scripts/tests/__fixtures__/pitfalls/` with **`.txt` suffixes** (`bad-unmount.test.tsx.txt`, `ok-unmount.test.tsx.txt`, `bad-flow.yaml.txt`, `ok-flow.yaml.txt`, `bad-tojson.test.tsx.txt`, …) so jest, ESLint, tsc and Maestro never pick them up; each bad line carries a trailing marker comment (`// EXPECT` / `# EXPECT`) and the test asserts findings == marked lines.

**(a) Un-awaited RNTL `unmount()`** — files: `git ls-files 'apps/mobile/**/*.test.ts' 'apps/mobile/**/*.test.tsx' 'apps/mobile/**/test-utils/**'`.
- Skip lines whose first non-space chars are `//`, `*` or `/*`; strip a trailing `// …` comment before matching.
- Call regex: `/(?<![\w$])((?:[A-Za-z_$][\w$]*\s*\.\s*)*)unmount\s*\(\s*\)(?!\s*\{)/g` (`unmounts` and method definitions `unmount() {` do not match).
- A match is OK if the text before it on the line ends with `/\bawait\s+$/`, or the previous non-blank line ends with `await`; or the line is preceded by `function ` (declaration); or the line carries `// pitfall-ok: <reason ≥ 10 chars>`.
- Everything else is a finding (incl. `act(() => view.unmount())`, `return view.unmount()`, bare `unmount();`).
- Real tree today: 0 findings (all 10 call sites are `await x.unmount()`). Scope is mobile only (web uses sync `@testing-library/react`).

**(b) Maestro `${…}` + regex quantifier on one line** — files: `git ls-files 'apps/mobile/.maestro/**/*.yaml'`.
- Skip lines whose first non-space char is `#`.
- Finding if the line matches `/\$\{[^}]*\}/` **and**, after removing every `\$\{[^}]*\}` segment, matches `/\{\d+(?:,\d*)?\}/` (covers `{n}`, `{n,}`, `{n,m}`).
- Escape: trailing `# pitfall-ok: <reason ≥ 10 chars>`. Fix pattern for authors: spell the repeat (`[0-9][0-9][0-9]`) or build the regex in a `runScript`.
- JS files under `.maestro/scripts/` are out of scope (template literals and quantifiers are legal there). Real tree today: 0 findings.

**(c) `JSON.stringify(<x>.toJSON())` without a replacer** — files as (a).
- Finding regex: `/JSON\.stringify\(\s*[\w$.]*\.toJSON\(\)\s*\)/` (a second argument means a replacer was given and does not match).
- Real tree today: **8 occurrences** (`CenterSwitcher.test.tsx` 1, `LedgerList.test.tsx` 3, `checkin/ScannerScreen.test.tsx` 4). Fixing them means editing existing tests (owner OK needed). **Recommended (option R):** a ratchet — baseline `scripts/tests/__fixtures__/pitfalls/tojson-baseline.json` = `{ "<path>": <count> }` for those three files; the check fails if any file exceeds its baseline count or a file not in the baseline has one. New code must use a cycle-safe serialiser (a `test-utils` helper with a `WeakSet` replacer). Option S: skip (c) entirely (zero cost, no protection). Option E: tester converts the 8 sites to the helper in this PR (needs owner OK as an existing-test edit; behaviour-preserving). The tester implements R unless the owner picks E or S.

Red/green: (a)–(c) are **green on arrival** on the real tree (like android-e2e-wiring guards 7–10); their non-vacuity is proven by the fixture cases, which must report exactly the `EXPECT` lines. The verifier checks the fixture assertions, not a red run, for these.

## 7. Tests for items 1 and 2 (tester, T1; all red until T2)
- **S1/S2 `scripts/tests/android-e2e-fingerprint.test.ts`** (node:test): works in a throwaway `git clone --quiet --shared <repo> <tmp>`; PATH-prepended shims for `java` (prints a fixed version) and, for the tool case, `node` via a wrapper; sets `ImageOS`. Asserts: same tree → same key twice; key matches `^wp-e2e-apk-v1-[0-9a-f]{64}$`; `cacheable=true` on a clean tree. Key **changes** after a committed change to each of: `apps/mobile/src/<any>.tsx`, `apps/mobile/src/app/<x>.test.tsx` (re-include), `packages/domain/src/<any>.ts`, `pnpm-lock.yaml`, `apps/mobile/app.json`, `apps/mobile/eas.json`, `apps/mobile/metro.config.js`, `apps/mobile/app.config.ts`, `.github/workflows/android-e2e.yml`, an env var `EXPO_PUBLIC_X` value, `WP_E2E` value, java shim version, `ImageOS`, the RN `libs.versions.toml` ndk value (fake `node_modules` file in the clone). Key **unchanged** after a committed change to `apps/mobile/.maestro/<flow>.yaml`, `apps/mobile/src/components/<x>.test.tsx`, `apps/web/**`, `sdlc/**`, `supabase/**`. `cacheable=false` with a reason when an input file is modified-uncommitted or an untracked input file exists. Manifest and stdout never contain a planted env value (`EXPO_PUBLIC_SECRETISH=zz-canary-123` → canary absent). The script text does not contain the scan-hook variable name.
- **S3 `scripts/tests/android-e2e-speed.test.sh`** (static, awk like the existing wiring tests): steps exist with the ids, `uses:` and `if:` expressions of §4.1/§5 **exactly**; order fp → apk restore → build → verify → apk save → flows → emulator; build step keeps its name and `env:` lines; no `restore-keys` in the file; no `actions/cache@` (combined action) for `.e2e-apk`; the only `key:` values for path `.e2e-apk` are `${{ steps.fp.outputs.key }}`; no other workflow under `.github/workflows/` mentions `wp-e2e-apk-` or `.e2e-apk`; `inputs.flows` appears only in the `WP_FLOWS:` env line; no `github.event.inputs`; no `${{ … }}` inside any `run:` of the new steps; `workflow_call` has no `flows` input; artifact `name:` expression as in §5; gradle line contains `--build-cache`.
- **S4 `scripts/tests/android-e2e-flows.test.ts`**: runs the script on a temp copy of `.maestro` with `GITHUB_OUTPUT`/`GITHUB_STEP_SUMMARY` temp files: empty → all kept, `scope=full`, FULL line; `signin-member, checkin` → exactly those two + `config.yaml` + `scripts/` remain, `scope=subset`, exact SUBSET line incl. `2 of 16`; each invalid input (`nope`, `config`, `../x`, `a/b`, `*`, `a,,b`, `Signin-Member`, 1001 chars) → exit 2 and every file still present.
- **S5 `scripts/tests/android-e2e-apk.test.ts`**: builds tiny zips with `zip` in a temp repo layout: `verify --hit false` with/without `e2e-scan` in `assets/index.android.bundle` → 0 / 1 and `.e2e-apk` written only on 0; `--hit true` refused when manifest differs by one byte, when `apk.sha256` mismatches, when the stored APK lacks the marker; accepted and copied to the install path when all match. `ndk` subcommand not tested (needs sdkmanager); verified on the cold run log.

## 8. Item 4 — tester agent checklist (`.claude/agents/sdlc-tester.md`)
This file is agent configuration. The orchestrator relays the owner's approval, but a relayed message is not the owner's own consent for configuration edits, so **the owner should confirm directly** before anyone edits it (or apply it themselves). Proposed text, appended as one paragraph after line 13:

> Known pitfalls (check before pushing): `await` every RNTL `unmount()` (and `await act(async …)`; never leave async work un-awaited inside `act`); call `jest.clearAllMocks()` in `beforeEach` when relying on RN preset mocks (they keep calls across tests); walk `props.children` of the rendered element, not host children, when asserting composite structure; pass `includeHiddenElements: true` for glyphs hidden from accessibility; mock `./lib/useOnline` and `@react-native-community/netinfo` in every route test; serialise trees with a cycle-safe replacer, never bare `JSON.stringify(screen.toJSON())`; in Maestro YAML never put `${…}` and a regex `{n}`/`{n,m}` on one line; postgrest-js builders are thenables that re-send the request on every `.then` — wrap a mocked or reused builder in `Promise.resolve(builder)` once. `scripts/tests/test-pitfalls.test.ts` enforces the unmount, Maestro and toJSON items.

## 9. architecture.md — proposed line (lock note)
The architecture lock is held by 06 (not started). Editing release policy item 1 is the only architecture change; the owner's approval of this PR covers a minimal policy-line edit, **but the orchestrator should confirm that with the owner** before T4 adds it. Proposed: in "Release & regression policy" item 1, replace
`Maestro runs the E2E-variant APK (`android-e2e.yml` local prebuild + gradle with `EXPO_PUBLIC_WP_SCAN_HOOK=1`, so the `e2e-scan` route exists; D-50); member-facing APKs never carry it.`
with
`Maestro runs the E2E-variant APK (`android-e2e.yml` local prebuild + gradle with `EXPO_PUBLIC_WP_SCAN_HOOK=1`, so the `e2e-scan` route exists; D-50); member-facing APKs never carry it. The APK is reused from the Actions cache only on an exact match of its input fingerprint (`scripts/ci/android-e2e-fingerprint.sh`: mobile app and workspace packages minus tests and flows, lockfile, the workflow file, build env, Node/Java/NDK/image; no restore-keys) and after its `e2e-scan` marker and manifest are verified; otherwise it is built (maint android-e2e-speed, owner 10 Dec). A `workflow_dispatch` run may name a subset of flows (`flows` input); it is marked SUBSET in the job summary and artifact name and never counts as a PR, nightly or release run; label and nightly runs always run every flow.`
Plus a header "Updated" note: `maint android-e2e-speed (owner 10 Dec): E2E APK cache + flow subset dispatch`. No decision-log row needed (no product/architecture decision beyond CI mechanics); if the owner wants one, D-60 with the same text.

## 10. Steps
Never batched (CI workflow change, D-44). One tester → builder → verifier loop.
- [ ] **T1 tester (red).** Write §6 (`test-pitfalls.test.ts` + fixtures + toJSON baseline per option R) and §7 S1–S5. Run `bash scripts/tests/run.sh fast` locally: pitfall tests green, S1–S5 red for "script missing"/"step missing", no other file changes result. Commit `test: maint android-e2e speed — fingerprint, flows, apk verify, wiring, pitfall checks (red)`, push, read the `ci` **unit** job only; handoff records run id, failing test names, one-line reason each. Must not touch existing tests.
- [x] **T2 builder.** `scripts/ci/android-e2e-fingerprint.sh`, `scripts/ci/android-e2e-apk.sh`, `scripts/ci/android-e2e-flows.sh`, `.github/workflows/android-e2e.yml` exactly per §4–§5. Nothing else. Unit job green, full `ci` green. Then the proof runs (§12). Commit `build: maint android-e2e speed — E2E APK cache, NDK pre-install, flow subset dispatch`. If the E2E marker is not found in a genuine build, or the cold→warm pair does not hit (e.g. the local anon key is not stable between runs), stop: `Blocked - needs architect`.
- [ ] **T3 verifier.** Red run reason (`gh run view <id> --log-failed`), green run, diff ⊆ "Files that change", no existing test edited, §3 table still holds (run `regression-wiring`, `eas-scan-hook`, `android-e2e-wiring` output in the unit log), §4.4 rules, no `${{ }}` in new `run:` lines, no secret or env value in logs, proof-run timings and summaries.
- [ ] **T4 reviewer + PR.** Review; after owner confirmation: architecture line (§9) and tester checklist (§8) as separate `arch:`/docs commits; PR with the proof table; label `mobile-e2e`.

## 11. Files that change
- New (builder): `scripts/ci/android-e2e-fingerprint.sh`, `scripts/ci/android-e2e-apk.sh`, `scripts/ci/android-e2e-flows.sh`
- Changed (builder): `.github/workflows/android-e2e.yml`, `.gitignore` (N-3, reviewer T4: ignore the `.e2e-apk/` and `.e2e-apk-fp/` work dirs of `android-e2e-{fingerprint,apk}.sh`; outside the fingerprint inputs, so the key does not change)
- New (tester): `scripts/tests/test-pitfalls.test.ts`, `scripts/tests/android-e2e-fingerprint.test.ts`, `scripts/tests/android-e2e-speed.test.sh`, `scripts/tests/android-e2e-flows.test.ts`, `scripts/tests/android-e2e-apk.test.ts`, `scripts/tests/__fixtures__/pitfalls/**`
- After owner confirmation: `.claude/agents/sdlc-tester.md` (§8), `sdlc/product/architecture.md` (§9 line only)
- Docs: `sdlc/maint/android-e2e-speed.md`
- Not changed: `scripts/ci/android-e2e-run.sh`, `android-e2e-guard.ts`, `android-e2e-diag.ts`, `apps/mobile/**` (incl. `.maestro`), `regression.yml`, `ci.yml`, `scripts/tests/run.sh`, every existing test.

## 12. Proof of done
| # | Run | Must show |
|---|---|---|
| P1 | `ci` on the last commit | full green; unit log shows S1–S5 + pitfall tests passing and the three existing wiring tests unchanged and passing |
| P2 | **Cold**: `android-e2e` on the PR (label `mobile-e2e`), last code commit | summary `E2E APK: built and stored (<key>)`; `Verify E2E APK` passes (marker found); Maestro all 16 flows green; `#44 summary:` line present; step timings recorded (build, Maestro, total) |
| P3 | **Warm**: "Re-run all jobs" of P2 (same ref, same commit) | summary `E2E APK: cache hit (<same key>)`; build, setup-gradle and NDK steps skipped; Maestro all green; total time recorded. Target ≤ 25 min (from ~45) |
| P4 | `workflow_dispatch` on the branch with `flows=signin-member` | summary `SUBSET – NOT a full run (1 of 16 …)`, artifact `results-android-e2e-SUBSET`, Maestro ran 1 flow |
| P5 | Timings table in the PR | per-step durations of P2 and P3 from `gh run view <id> --json jobs` next to baseline 48539401763 |
Fail-closed behaviour (wrong code → no reuse) is proven by S2/S5 in P1, not by poisoning a real cache.

## 13. Risks
- **R1 Hermes marker** (Likely ok): string table keeps `e2e-scan`; disproved → T2 blocked → architect picks an alternative marker (e.g. a build-time asset written by the E2E build step).
- **R2 Local anon key stability** (Likely): Supabase CLI 3.4.0 local keys are fixed defaults; if not, every run misses (safe, just slow) — P3 shows it.
- **R3 Cache budget** (10 GB/repo, LRU): APK ~100 MB per key, NDK ~1 GB (main only), Gradle (existing). Eviction only costs speed.
- **R4 Missed input** (fail-open risk): an input outside the pathspecs that changes the APK. Mitigated by including the whole workflow, `packages/`, root config and the `workspace:` dependency check; RN/Gradle/Expo versions come via the lockfile. Native code outside these paths does not exist in this repo (prebuild `--clean` regenerates `android/`).
- **R5 `--build-cache`**: content-keyed and relocatable; if it ever produces a bad APK, the marker check and Maestro catch it; removal is a one-word change.
- **R6 Subset misuse**: mitigated by dispatch-only input, SUBSET summary + warning + artifact name; the release policy line (§9) forbids citing it.

## Deviations from plan
- T2 (builder): (1) fingerprint `tool java` = first line of `java -version` that does not start with `Picked up ` (JVM `JAVA_TOOL_OPTIONS` notices echo env values and would make the key host-dependent); (2) the fingerprint also writes `<out-dir>/status` (`ok` or the not-cacheable reason) so `android-e2e-apk.sh verify` can print `E2E APK: built, not cached (<reason>)` without a second env input on the verify step; (3) the moved setup-gradle step is named `Set up Gradle`; the APK/NDK cache steps and the upload-artifact `with:` use block style (a flow mapping cannot hold `${{ }}`); (4) the cold android-e2e run was dispatched after `ci` attempt 1 (unit, lint, typecheck, build, db, functions green; web e2e failed in `playwright install --with-deps`: apt `Unable to locate package fonts-ipafont-gothic`, runner mirror) and before attempt 2 finished green; (5) §9 "Updated" header note not added (brief: the one release-policy sentence only); (6) shellcheck not run (not installed; install refused in this workspace), `bash -n` only.

- T4 (reviewer I-1, orchestrator decision: keep history): the §9 sentence landed in 26701b4 under `build:` because of the orchestrator's brief; content matches §9 word for word (verifier T3, reviewer T4); accepted by the orchestrator (no rewrite: the cold, warm and subset proof runs and ci 48571966935 cite 26701b4); header note added in 970518f (`arch:`).

## Session log
### 2026-12-10 · architect
- **Read:** CLAUDE.md, architecture.md (release policy 1, D-07/D-50/D-52), roadmap (locks: 06 holds both), `.github/workflows/android-e2e.yml`, `regression.yml` (android job), `scripts/ci/android-e2e-run.sh`, `scripts/tests/{regression-wiring,eas-scan-hook,android-e2e-wiring}.test.sh`, `scripts/tests/run.sh`, `apps/mobile/{app.config.ts,metro.config.js,eas.json,package.json,.maestro/config.yaml}`, `.claude/agents/sdlc-tester.md`; grep of current pitfall occurrences.
- **Produced:** this design doc.
- **State:** design ready for T1. No code, test, architecture.md or agent-file edit made.
- **Assumptions:** no existing-test contract change needed [Certain, from reading the three tests]; Maestro runs a subset when other top-level yaml files are removed (`config.yaml` uses `"*.yaml"`) [Certain]; Hermes bundle keeps `e2e-scan` readable [Likely]; NDK version lives in RN `gradle/libs.versions.toml` [Likely; `unknown` fallback is safe]; local anon key stable across runs [Likely]; `--build-cache` shortens cold builds [Uncertain, measured in P2].
- **Next:** orchestrator confirms with the owner (1) the §9 architecture line under 06's lock, (2) the §8 agent-file edit, (3) toJSON option R/S/E; then T1 tester.

#### owner · decisions · 2026-12-10
- Owner (directly, in chat): (1) yes — this PR may edit the one release-policy sentence in architecture.md per §9 (architecture lock held by 06, not started; minimal edit approved); (2) yes — add the §8 known-pitfalls paragraph to `.claude/agents/sdlc-tester.md` (applied by the orchestrator in this commit); (3) toJSON check = **R, ratchet** (fail only if a file's count of bare `JSON.stringify(screen.toJSON())` rises or a new file adds one; the 8 existing uses stay).
- Next: tester T1.

#### tester · T1 · 2026-12-10
- **Read:** CLAUDE.md, architecture.md (release policy 1, test paths), this doc in full (incl. owner decisions 6618486), `.github/workflows/android-e2e.yml`, `scripts/tests/run.sh`, the three existing wiring tests (style; not edited), mobile test files and flows (pitfall survey).
- **Produced (5a140fd, `test:`):** `scripts/tests/test-pitfalls.test.ts` + `scripts/tests/__fixtures__/pitfalls/` (`bad-`/`ok-` `.txt` fixtures for (a) unmount, (b) Maestro, (c) toJSON; `tojson-baseline.json` = CenterSwitcher 1, LedgerList 3, ScannerScreen 4 = 8, counted by grep); `scripts/tests/android-e2e-fingerprint.test.ts` (S1/S2, 27 cases), `scripts/tests/android-e2e-speed.test.sh` (S3, 16 cases), `scripts/tests/android-e2e-flows.test.ts` (S4, 17 cases), `scripts/tests/android-e2e-apk.test.ts` (S5, 12 cases). No existing test, source, workflow or `run.sh` touched.
- **Red run:** `ci` 48568938677 (workflow_dispatch on 5a140fd), job `unit` 149231458398 = failure; `ℹ tests 116, pass 61, fail 55` + `android-e2e-speed.test.sh FAILED`. `regression-wiring`, `eas-scan-hook`, `android-e2e-wiring`: all ok in the same log. Pitfall checks (a)–(c): 14/14 green (green on arrival per §6; non-vacuity from the fixture cases).
  - S1/S2 `android-e2e-fingerprint.test.ts`, all 27 cases — `fingerprint script missing: scripts/ci/android-e2e-fingerprint.sh (T2 builder)`.
  - S4 `android-e2e-flows.test.ts`, 16 cases (all but the green guard "real flow set is 16 flows") — `flows script missing: scripts/ci/android-e2e-flows.sh`.
  - S5 `android-e2e-apk.test.ts`, all 12 cases — `apk script missing: scripts/ci/android-e2e-apk.sh`.
  - S3 `android-e2e-speed.test.sh` cases 1–12, 14–16 — new steps/ids/`if:`/inputs absent in `android-e2e.yml` (5: setup-gradle has no `if:`; 6: build step lacks `id: build`, `if:`, `--build-cache`); case 13 (no other workflow mentions the APK cache) green on arrival.
- **State:** T1 done, red confirmed for the stated reasons only. Local `bash scripts/tests/run.sh fast`: same 55 + S3, everything else green; `pnpm lint` on the new files and `pnpm typecheck` clean.
- **Assumptions:**
  - [Certain] toJSON baseline = 8 (1/3/4).
  - [Likely] (a) also ignores a TS signature with a return type (`unmount(): Promise<void>`, regex adds `(?!\s*:)`); the design regex alone flags type members. Cost: `cond ? x.unmount() : y` is not flagged.
  - [Likely] S4 summary `<names>` = the selected names joined by `, `, input order or sorted (both accepted).
  - [Likely] Scripts resolve paths from the repo root / cwd. The tests copy each script into a temp git repo and run it there, so none can prune or write the real tree. S5 builds hit=true stores through a hit=false run, so the `apk.sha256` format stays the builder's.
  - [Likely] S1 asserts the NDK-not-found `::warning` text verbatim from §4.2, and that the key is exactly `wp-e2e-apk-v1-` + sha256 of `manifest.txt` bytes.
  - [Likely] S3 accepts `if:` bare or wrapped in `${{ }}`, and `with:`/`env:` in block or flow style.
- **Next:** builder T2 (scripts + workflow per §4–§5; the tests above are the contract).

#### builder · T2 · 2026-12-10
- **Read:** CLAUDE.md, architecture.md (release policy 1), this doc in full (design, owner decisions 6618486, tester handoff 8da28ac), the five T1 tests, `android-e2e.yml`, the three existing wiring tests (not edited).
- **Produced (26701b4, `build:`):** `scripts/ci/android-e2e-fingerprint.sh`, `scripts/ci/android-e2e-flows.sh`, `scripts/ci/android-e2e-apk.sh` (new, mode 755), `.github/workflows/android-e2e.yml` (§4.1 steps 5–14, `workflow_dispatch.inputs.flows`, `--build-cache`, SUBSET artifact name), `sdlc/product/architecture.md` (the one §9 release-policy sentence, owner approved; nothing else). No test, `android-e2e-run.sh`, `regression.yml` or `ci.yml` touched; scan-hook variable not named in any new script.
- **Local:** `bash scripts/tests/run.sh fast` rc 0 (S1–S5 56/56, S3 16/16, regression-wiring / eas-scan-hook / android-e2e-wiring ok); `pnpm lint` 0; `pnpm typecheck` 0; `bash -n` on the three scripts.
- **ci (P1):** 48571966935 on 26701b4: attempt 1 web e2e failed on the runner's apt mirror (Playwright deps, unrelated); attempt 2 (re-run failed jobs) **all green**, incl. evidence summary.
- **Proof runs (android-e2e, ref `maint/android-e2e-speed`, 26701b4):**

  | Run | Id | Total (job) | Build APK | Maestro | APK cache | NDK | `#44 summary` |
  |---|---|---|---|---|---|---|---|
  | Baseline (before) | 48539401763 | ~45 min | 20.1 min | 14.8 min | — | Gradle download | — |
  | P2 cold (dispatch, all flows) | 48573613923 attempt 1 | 39.8 min (14:54:49–15:34:36) | 21.5 min | 14.7 min (16/16 in 12m 22s) | miss → `E2E APK: built and stored (wp-e2e-apk-v1-3a061a5f…31543)`, `Cache saved` | miss; `Installing NDK 27.1.12297006 (attempt 1)` → installed, 30 s; setup-gradle 26 s; Save NDK skipped (not main) | flows=16 failed=0 phone_input=0 crash_anr=0 relaunch=0 settle_timeout=0 |
  | P3 warm (REST rerun of P2) | 48573613923 attempt 2 | **16.7 min** (15:35:25–15:52:07) | skipped | 14.6 min (16/16 in 12m 17s) | **hit**, same key, `E2E APK: cache hit (…)`, verify pass | restore/install/setup-gradle skipped | flows=16 failed=0 phone_input=0 crash_anr=0 relaunch=0 settle_timeout=0 |
  | P4 subset (`flows=signin-member`) | 48585638716 | 4.7 min (15:52:54–15:57:36) | skipped (hit, same key) | 3.0 min (1/1) | hit | skipped | flows=1 failed=0 phone_input=0 crash_anr=0 relaunch=0 settle_timeout=0 |

  P4 summary: `### Android e2e scope: SUBSET – NOT a full run (1 of 16 flows: signin-member). Does not count for a PR, nightly or release.`; artifact `results-android-e2e-SUBSET`. P2/P3 summary `FULL (all 16 flows)`.
- **State:** T2 done. Risk R1 (Hermes marker) disproved as a blocker: `Verify E2E APK` found `e2e-scan` in the genuine build. R2 (local anon key stable) holds: a fresh dispatch (P4) hit the same key. `--build-cache` did not shorten the cold build (21.5 vs 20.1 min): on a branch setup-gradle is read-only and main has no build-cache entries yet; the nightly on main will seed them.
- **Assumptions:** [Certain] the three existing wiring tests unchanged and green (local + ci unit). [Certain] warm target ≤ 25 min met (16.7). [Likely] the NDK cache is first written by the next main nightly (`Save Android NDK` main only, by design). [Uncertain] whether `--build-cache` helps a cold build once main's Gradle cache holds task outputs; measure on a later cold run. [Likely] the job log still prints `FIXTURE_PIN` in step env blocks (pre-existing #63, not changed here).
- **Next:** verifier T3 (red 48568938677 unit 149231458398; green ci 48571966935 attempt 2; proof runs above; diff ⊆ §11 + the §9 sentence).

### 2026-12-10 · architect (T4 follow-up)
- **Read:** reviewer T4 findings (I-1, N-1..N-9) via the orchestrator brief; architecture.md header; this doc §4.4, §9, Deviations.
- **Produced:** 970518f (`arch:`) architecture.md "Updated" header note only (§9, owner 10 Dec; deviation 5 closed); this commit (`plan:`) adds the §4.4 cache recovery note (N-5) and the I-1 record under Deviations.
- **Deferred to a follow-up issue (orchestrator opens it):** N-1 run-name/job-name SUBSET suffix · N-2 nightly fresh-build option · N-6 E2E marker match on `./e2e-scan.tsx` instead of `e2e-scan` · N-7 S2/S4 coverage gaps · N-8 NDK path via `ANDROID_HOME` · N-9 concurrency group for subset runs. N-3 (`.gitignore`) is fixed in this PR by the builder.
- **State:** I-1 resolved by record (option 2, history kept); no script, workflow or test touched by the architect.
- **Assumptions:** [Certain] architecture.md diff is the header line only. [Likely] the owner's §9 approval covers the header note (§9 proposed both together).
- **Next:** builder N-3; orchestrator opens the follow-up issue and the PR (label `mobile-e2e`).
