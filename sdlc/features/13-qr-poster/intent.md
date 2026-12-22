# Intent: QR poster from the console
Author: Sid Krishnaraj (drafted by planner) · Status: **approved (owner, 21 Dec 2026 18:45 IST: all recommendations — nav "Check-in poster" + button on the platform admin centre page; server route, shared pure builder; PNG + A5 print page; hidden for inactive centres; no audit row; credit line follows 09 combo wording; the `center-qr.test.ts` credit-line edit and nav test edits approved)** · Date: 2026-12-21 · Facts read on `feat/13-qr-poster` at 950c1da (= main)
Roadmap item: 13-qr-poster · Release: R1.1 (batch R1.1-A, in parallel with 09) · Metric: Adoption ("Pilot visits recorded digitally ≥ 80 %", O-1 of 08). A center can only check members in once its QR is on the wall [Certain: product.md metrics table; R1.1 row 13 on `roadmap/r1-1-plan` 973ff3c, not yet on main].

## Owner decisions so far
- **19 Dec:** "second after R1" (Later list): "Download QR poster" on the center page for that center's admins and platform admins. PNG + A5 print page that encode `centerQrUrl(slug)`, with the same output as `scripts/center-qr.ts` and tests that pin both to the same link. Read-only, no database change, active centers only [Certain: roadmap.md l.20].
- **21 Dec 18:24 IST:** moved into R1.1. R1.1 is a full release: prod has no Pondicherry and no real members until R1.1 passes its gate. Batch R1.1-A = 09 ∥ 13. 13 has no migration. 09 holds the schema lock [Certain: `roadmap/r1-1-plan` roadmap.md l.18, l.45–46].
- **21 Dec, item 2 / answer 5:** the copy says "Tea + Shake Combo - 1 Credit". Tea is never called free (see O-6).

## Problem
- **Only an engineer can make a poster today.** The only path is `node scripts/center-qr.ts --slug <slug> --name <name>` on a machine with the repo checked out [Certain: `scripts/center-qr.ts` l.1–7]. The owner or a center admin cannot get the Pondicherry poster, or a replacement for a torn poster, from the console.
- **The script's poster now has the wrong text.** It prints "Tea is free. Each shake uses 1 credit." [Certain: `scripts/center-qr.ts` l.91; pinned by `scripts/tests/center-qr.test.ts` l.204]. This is the wording the owner removed on 21 Dec. A poster printed now would contradict the app after R1.1.
- **Center admins have no center page.** `/console/centers/[slug]` sends anyone who is not a platform admin back to `/console` [Certain: `apps/web/app/console/centers/[slug]/page.tsx` l.16]. A center admin's console uses the active center (Staff, Members, Queue, Drinks menu), not a center page [Certain: `apps/web/components/console/nav.ts` l.15–48]. "The center page for that center's admins" does not exist yet (O-1).

## Proposed outcome (≈ 2–3 working days, S–M)
- A **"Download QR poster"** control for one active center gives two things:
  - **PNG:** `<slug>.png`, byte-identical to the script's PNG for the same slug.
  - **Print page:** the A5 poster HTML, opened in a new tab for the browser's Print, identical to the script's `<slug>.html` for the same slug and name.
- **One shared poster builder** is used by both the script and the console. It holds the QR options (1024 px, ECC M, margin 4, black on white) and the HTML template, so the two outputs cannot drift [Certain: options at `scripts/center-qr.ts` l.55–61].
- The QR still encodes exactly `centerQrUrl(slug)` = `https://wellness-pass-india.vercel.app/c/<slug>` [Certain: `packages/domain/src/qr.ts` l.4, l.16–18]. `QR_BASE_URL_FINAL` is true, so there is no DRAFT line [Certain: l.7]. D-47 does not change.
- **Who can use it:** center admins for their active center, and platform admins for any active center. The center is named explicitly in the request and checked against the viewer's eligible centers (D-30). The same pattern exists in `GET /console/queue/live?center=<uuid>` [Certain: `apps/web/app/console/queue/live/route.ts` l.19–36].

## Users & systems affected
- **Users:** center admins and platform admins (web console). Members, staff and the TV are unchanged.
- **Code (expected):** `scripts/center-qr.ts`, a new console route or page and its button, and the shared builder (location per O-2). Also `apps/web/package.json` + `pnpm-lock.yaml` (`qrcode` 1.5.4 is a root devDependency only and has no types in the repo [Certain: `package.json` l.29; `apps/web/package.json` l.13–21; no `@types/qrcode` or `declare module 'qrcode'`]).
- **No database, RLS, Edge Function or architecture.md change.** Center name and slug already reach the console under RLS: `centers_select` allows platform admins and the caller's own centers [Certain: M 20261201000001 l.194–196]. `ConsoleCenter` carries `id, name, slug` [Certain: `apps/web/lib/access.ts` l.68–74]. A read-only download adds no write path, so it needs no audit row (D-22 covers privileged writes) and no lock [Likely]. If the shared builder lives in `packages/domain`, it adds a pure function and no new rule, so it needs no D-entry [Likely].

## Success metrics
1. **Same link (CI):** jsQR decodes the console PNG and the script PNG for `e2e-center` to exactly `centerQrUrl('e2e-center')`, and the two PNGs are byte-identical. jsqr and pngjs are already pinned [Certain: `package.json` l.26–27]. `qrcode` output is deterministic for the same input and options [Likely].
2. **Same poster (CI):** the console print page equals the script's `.html` for the same slug and name. The text matches the copy the owner approves (O-6).
3. **Access (Playwright, ephemeral stack):** a center admin gets their own center's poster. They get 403 for another center or an inactive center, with no body that reveals whether the center exists. A platform admin gets any active center. Inactive → refused (O-4).
4. **Adoption enabler (manual, staging gate):** the owner prints the staging test-center poster from the console on A5. A real Android phone scans it and opens Confirm center. Done once at the R1.1 manual checklist.

## Constraints
- **D-30:** the center is named explicitly (uuid or slug in the request) and checked against `access.centers`. The active-center cookie only picks what the page shows [Certain: D-30, architecture.md l.111].
- **Runtime:** route handlers here declare no `runtime`, so they run on Node on Vercel [Likely: no `export const runtime` in `apps/web/app`]. `qrcode` is pure JS (its PNG path uses `pngjs`), so it runs there [Likely].
- **CSP:** `img-src 'self' data:` and `style-src 'unsafe-inline'` allow the poster's data-URL image and inline `<style>` [Certain: `apps/web/next.config.ts` CSP l.5–14]. The print page must not need a script.
- **Android E2E APK cache:** `pnpm-lock.yaml`, `package.json` and `packages/**` are fingerprint inputs [Certain: `scripts/ci/android-e2e-fingerprint.sh` l.35]. Adding `qrcode` to `@wp/web` costs one cold APK build (~40 min, once). 09 changes `apps/mobile` copy anyway, so R1.1 pays that cost regardless [Likely].
- **Test data:** fixtures only (`e2e-center` / "E2E Center"). No member data appears on the poster [Certain: `center-qr.test.ts` l.30–31, l.210ff].

## Behaviour that must not change
- `centerQrUrl`, `QR_BASE_URL`, `QR_BASE_URL_FINAL`, `QR_HOSTS`, `parseCenterQr` (D-47). Printed posters keep scanning.
- The `/c/<slug>` static page.
- The script's command-line interface, exit codes (0/2), file names, no-network rule and refusal cases.
- The center detail page for inactive centers (Reactivate only).
- The existing access rules: center admins never reach `/console/centers/[slug]`.

## Out of scope
- PDF output, SVG, other paper sizes, bulk or "all centers" posters.
- Logo or branding changes beyond the script's current layout.
- Posters for inactive centers.
- Member-facing or TV QR.
- A new QR domain or `QR_HOSTS` change.
- Audit rows for downloads.
- Any migration or architecture.md change.

## Open questions (owner) — recommendations
- **O-1 Where center admins find it.** (a) A new nav entry "Check-in poster" (`/console/poster`, both roles, active center, `needsCenter`), plus the button on the platform admin's center detail page. (b) A card on the console home for the active center. (c) Platform admin only. **Recommend (a):** it matches Drinks menu and Queue. It changes the nav order pinned in `lib/console-nav.test.ts`, which needs an O-7 ruling.
- **O-2 Server route vs client-side generation.** **Recommend a server route.** It reuses the queue/live access pattern, keeps `qrcode` out of the browser bundle, and lets CI compare bytes. Shared builder location: `packages/domain` (pure function, no `qrcode` dependency; the script already imports domain sources [Certain: `center-qr.ts` l.29–30]) **recommended**, over a copy in `apps/web`.
- **O-3 PNG + print page vs PDF.** **Recommend PNG + print page.** It matches the script and D-47, and needs no PDF dependency.
- **O-4 Inactive centers.** Hide or disable the control. **Recommend hidden**, as "+ Add center admin" is today [Certain: `[slug]/page.tsx` l.81]. The route also refuses inactive centers on its own.
- **O-5 Audit.** **Recommend no audit row:** the download is read-only and public-safe, since the same QR hangs on the wall.
- **O-6 Poster wording.** The script line "Tea is free. Each shake uses 1 credit." breaks owner item 2. **Recommend 13 change the line in the shared builder**, so the script and the console change together, to 09's approved combo wording, e.g. "Tea + Shake Combo - 1 Credit". 09 owns the copy text; 13 owns the poster file. Otherwise everything else in the script output is reused exactly: brand line, name, the three steps, "Center code: <slug>".
- **O-7 Test contract ruling.** The tester may change exactly: `scripts/tests/center-qr.test.ts` l.204 (credit line, per O-6), and the nav assertions in `lib/console-nav.test.ts` if O-1 (a) is chosen. **Recommend approve.**
