# Plan: maint prod-qr-domain (R1 prod go-live)
Status: approved (owner chat 18 Dec 2026 21:12–21:27 IST) · Base: main

## Owner decision (D-47 "Open: final domain")
- Prod web = Vercel production domain **`wellness-pass-india.vercel.app`** (owner 18 Dec 21:27). It becomes the address encoded in every center QR (`QR_BASE_URL`) and posters are no longer DRAFT (`QR_BASE_URL_FINAL = true`).
- Owner may move to an own domain later: a later app update adds the new host to `QR_HOSTS` and keeps this one, so printed posters keep working in the app.
- `QR_HOSTS` = `wellness-pass-india.vercel.app` (prod) + `wellnesspass-dev.vercel.app` (kept so dev/staging DRAFT posters already printed or shown keep scanning in dev/staging apps). `wellnesspass-nine.vercel.app` is not used anywhere and is not added.
- Owner-approved change to existing tests that pin the placeholder (`qr.test.ts` "QR_BASE_URL_FINAL === false" etc.): they now pin the final values above; no other assertion loosened.

## Files that change
- `packages/domain/src/qr.ts` (builder: the three constants only)
- tests pinning the constants (tester): `packages/domain/src/qr.test.ts`, `packages/domain/src/checkin.test.ts`, `scripts/tests/center-qr.test.ts`, mobile tests that encode the dev host if they assert it is the only/base host (`apps/mobile/src/lib/checkin.test.ts`, `components/checkin/ScannerScreen.test.tsx`, `src/e2e-scan.test.tsx`), `apps/web/lib/local-sql-guard.test.ts` only if it pins the host
- `sdlc/product/architecture.md` D-47 amendment (architect; no lock held, owner OK)
- this plan

## Steps
- [ ] Q1 tester: update the pinned constants' tests (red), handoff.
- [x] Q2 builder: qr.ts constants. Mobile change is JS-only (EAS Update), `mobile-native-unchanged` must stay green.
- [x] Q3 architect: D-47 amended (final domain, owner 18 Dec; QR_HOSTS keeps dev for test posters).
- [ ] Q4 verifier, then owner OK to merge.

## Session log

### 2026-12-18 — tester (Q1)
- **Read:** CLAUDE.md, architecture.md (D-47, Test paths), this plan; `packages/domain/src/qr.ts`, `scripts/center-qr.ts`; every test path that names `QR_BASE_URL`, `QR_HOSTS`, `QR_BASE_URL_FINAL`, `wellnesspass-dev.vercel.app` or `DRAFT`.
- **Produced (owner-approved test change, 18 Dec):**
  - `packages/domain/src/qr.test.ts` L7–11: `HOST` → `PROD_HOST = 'wellness-pass-india.vercel.app'`, `DEV_HOST = 'wellnesspass-dev.vercel.app'`, `HOSTS = [PROD_HOST, DEV_HOST]`.
  - L13–15: describe renamed "final domain, owner 18 Dec, D-47"; `QR_BASE_URL_FINAL === false` → `=== true`.
  - L18–20: `QR_BASE_URL` = `https://${PROD_HOST}`, `QR_HOSTS` contains `PROD_HOST`.
  - L23–25 (new): `QR_HOSTS` is exactly {prod host, dev host} (sorted compare).
  - L33: `centerQrUrl('e2e-center')` = `https://wellness-pass-india.vercel.app/c/e2e-center`.
  - L50–52 (new): `it.each(HOSTS)` both hosts accepted.
  - L62 and the rejection describe (~L71): `describe` → `describe.each(HOSTS)`, so the trailing-slash cases and all 38 existing rejection cases (other host, subdomain, host-as-prefix, trailing dot, http, ports, query, fragment, userinfo, extra path, slug rules…) now run for the prod host as well as the dev host; no case removed or loosened.
  - L106–122 (new): look-alikes → null: `wellness-pass-india.vercel.app.evil.com`, `wellnesspass-dev.vercel.app.evil.com`, `wellnesspassindia.vercel.app`, `wellnesspass-india.vercel.app`, `wellness-pass-india.vercel.com`, `wellness-pass-india.vercel.app.test`, `wellnesspass-nine.vercel.app` (unused alias), `wellnesspass.vercel.app`, prod host with trailing dot, `evil.` subdomain of prod host.
  - `scripts/tests/center-qr.test.ts` L6–7: header note of the owner decision. L40–41: `EXPECTED_QR_BASE_URL = 'https://wellness-pass-india.vercel.app'`. L43: expected payload built from `EXPECTED_QR_BASE_URL` (was the value read from qr.ts). L44: `SUFFIX = ''` (was `-DRAFT` while not final). L145–149: test renamed "writes exactly <slug>.png + .html (final, no -DRAFT), no svg"; asserts `QR_BASE_URL_FINAL === true` (was false), `QR_BASE_URL === EXPECTED_QR_BASE_URL` (new), files `[e2e-center.html, e2e-center.png]`. L193: test renamed "… no DRAFT line". L206–207: poster text must **not** include "DRAFT – do not print" (was must include) and the HTML has no `DRAFT` anywhere.
  - Left unchanged (dev host used only as a sample valid QR, still in `QR_HOSTS`): `apps/mobile/src/lib/checkin.test.ts` (SCAN_A/B), `apps/mobile/src/e2e-scan.test.tsx` (CENTER_QR), `ScannerScreen.test.tsx` (uses `centerQrUrl`/`QR_BASE_URL` dynamically), Maestro flows' `e2e-scan?url=…wellnesspass-dev…`, `apps/web/lib/local-sql-guard.test.ts` (`WP_BASE_URL` env sample, does not pin the QR host), `packages/domain/src/checkin.test.ts` (export-name list only).
- **Local red (constants not yet changed):** `@wp/domain` 6 failed / 2378 passed: `QR_BASE_URL_FINAL === true` (false), `QR_BASE_URL is the prod domain…` (got dev URL), `QR_HOSTS is exactly…` (got dev only), `centerQrUrl(slug)` (dev URL), `https://wellness-pass-india.vercel.app/c/<slug> → slug` (null), `one trailing / ok (wellness-pass-india.vercel.app)` (null). `center-qr.test.ts` 5 failed / 2 passed: test 1 `QR_BASE_URL_FINAL is true… false !== true`; tests 2–5 fail because `e2e-center.png/.html` do not exist (script still writes `-DRAFT` names: empty PNG → pngjs "read requests waiting on finished stream", 0 data URLs, no poster text, "PNG written"). Mobile suites (checkin, ScannerScreen, e2e-scan) 30/30 pass; lint 0; typecheck 0.
- **CI red:** PR #131, ci run 50332806073 (commit 2049cd1), job `unit` 155264825982 failed: the same 6 `@wp/domain` `qr.test.ts` cases as above, each for the constants (FINAL false, dev base URL, dev-only `QR_HOSTS`, prod host → null). `pnpm -r` stops at the first failing package (`ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL`), so `scripts/tests/run.sh fast` (center-qr.test.ts) did not run in that job; its red is the local run above and it must pass in the builder's green run.
- **State:** Q1 tests written, red in CI.
- **Assumptions:** [Certain] Q2 changes only the three constants; `scripts/center-qr.ts` already drops `-DRAFT` and the DRAFT line when FINAL is true, so no script change is needed. [Likely] `QR_HOSTS` order is free (test compares sorted). [Certain] no testIDs needed.
- **Next:** builder Q2 (qr.ts constants: `QR_BASE_URL = 'https://wellness-pass-india.vercel.app'`, `QR_BASE_URL_FINAL = true`, `QR_HOSTS = ['wellness-pass-india.vercel.app', 'wellnesspass-dev.vercel.app']`).

### 2026-12-18 — builder (Q2)
- **Read:** CLAUDE.md, architecture.md (D-47), this plan, tester Q1 handoff (red run 50332806073), `packages/domain/src/qr.ts`.
- **Produced:** `packages/domain/src/qr.ts` only: `QR_BASE_URL = 'https://wellness-pass-india.vercel.app'`, `QR_BASE_URL_FINAL = true`, `QR_HOSTS = ['wellness-pass-india.vercel.app', 'wellnesspass-dev.vercel.app']`; doc comments say the final domain was set by the owner on 18 Dec (D-47) and the dev host is kept for dev/staging test posters. `centerQrUrl`/`parseCenterQr` unchanged. No test path touched; no testIDs.
- **Local green:** `pnpm --filter @wp/domain test` 2384 passed / 1 skipped (incl. the 6 Q1 red cases); `bash scripts/tests/run.sh fast` 154/154 (incl. `center-qr.test.ts` 7/7 and `mobile-native-unchanged` ok, fingerprint unchanged); mobile checkin + ScannerScreen + e2e-scan 30/30; `pnpm lint` 0; `pnpm typecheck` 0.
- **Deviations from plan:** none.
- **State:** Q2 done pending the PR #131 ci green run on this commit.
- **Assumptions:** [Certain] mobile change is JS-only (EAS Update), native fingerprint unchanged. [Likely] the deployed apps accept prod-domain QRs only after the next web deploy/EAS Update carrying this commit.
- **Next:** architect Q3 (D-47 amendment), then verifier Q4.

### 2026-12-18 — architect (Q3)
- **Read:** CLAUDE.md, architecture.md (D-47, D-62, Environments & deploy), roadmap.md (locks: none), this plan incl. tester Q1 and builder Q2 handoffs.
- **Produced:** `sdlc/product/architecture.md` only (no lock held; owner OK 18 Dec 21:12–21:27 IST): header Updated 2026-12-18; Backend line prod ref `dlixurwqnqzbzonsxxhj` (publishable/secret keys, D-67); Environments table prod row (Supabase `dlixurwqnqzbzonsxxhj` (Pulsebay Ai Pro org); Web "Vercel prod project, production domain `wellness-pass-india.vercel.app` (public; owner 18 Dec)"); `center-qr.ts` sentence: `QR_BASE_URL_FINAL` set since 18 Dec, posters final; D-47 amended (final domain, `QR_BASE_URL`, `QR_BASE_URL_FINAL` = true, `QR_HOSTS` prod + dev, later own domain added to `QR_HOSTS` keeping this one) and "Open: final domain" replaced; new D-67 (prod on new API keys, proven on staging runs 50306398293/50314921472, dev keeps legacy keys; R1 prod gate = 1 green nightly after the staging gate, owner 18 Dec 18:37, risk accepted); one-clause pointer to D-67 in the Nightly policy "Green for the R1 gate" so the 5-night text does not contradict it.
- **State:** Q3 done. Docs-only commit (CI "what changed" skip).
- **Assumptions:** [Certain] values match `packages/domain/src/qr.ts` after Q2. [Likely] staging also stays on the new keys (D-67 names dev only as legacy, per owner brief). [Uncertain] roadmap.md still says "5-night streak (gates prod)" and lists the key move under Later; roadmap is main-only, so its update belongs to the R1 close-out on main.
- **Flag for roadmap.md (main, owner OK):** R1 status line "5-night streak (gates prod)" → 1 green nightly after the staging gate (D-67); drop Later item "move to Supabase publishable/secret API keys before prod" (done for prod, D-67).
- **Next:** verifier Q4, then owner OK to merge.
