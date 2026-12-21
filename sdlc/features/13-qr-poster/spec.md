# Spec 13: QR poster from the console
Intent: ./intent.md (approved, owner 21 Dec 2026 18:45 IST: all recommendations O-1 (a) … O-7) · Status: **approved (owner, 21 Dec 2026 18:54 IST, all recommendations; architect rulings Q-T1..Q-T5 applied 21 Dec)** — the Q-T3 test edit (`apps/web/e2e/menu.spec.ts`) is **pending owner OK** · Date: 2026-12-21
Drafted by sdlc-architect (technical sections). UX: designer (see ux.md, separate pass). Test strategy: tester, after the spec merges.
Branch: `feat/13-qr-poster` from main 950c1da. Release R1.1, batch R1.1-A (09 ∥ 13).
Locks: **none.** No migration (schema lock not needed; 09 holds it). No architecture.md edit in this branch: the architecture lock goes to 09 in R1.1-A, so the D-47 amendment below is listed under "flag for architecture.md" and is applied by whoever next holds the lock (or on main with the owner's OK) after this spec is approved.
Evidence tags: [Certain] (file:line, read on `feat/13-qr-poster` at 950c1da) · [Likely] · [Uncertain]. "web" = `apps/web/`.

## Conflicts with the intent or architecture (read first)
- **None blocking.** One refinement of the intent: "byte-identical PNG" holds for one Node/zlib build. CI compares the script's PNG and the console's PNG on the same runner (byte-equal); hosted runs (Vercel's Node) compare the decoded payload and the HTML outside the data URL (R-1, decision 6).
- 09 does not touch `scripts/center-qr.ts` or the poster (09 intent "Out of scope" lists "QR poster") [Certain: `feat/09-pilot-copy-display` 6d505c7, intent l.53]. 13 owns the poster credit line; the text is 09's approved string, verbatim (09 O-7).

## User stories & acceptance criteria
US-1 (center admin): I download my center's check-in poster from the console, so I can print or replace it without an engineer.
US-2 (platform admin): I download the poster of any active center from its center page, so I can set up a new center (Pondicherry).
US-3 (owner): the console poster and the script poster are the same thing, so there is one poster and one link.

- **AC-1 Same link.** Given the fixture center `e2e-center` / "E2E Center", when the console PNG is fetched, then jsQR decodes it to exactly `centerQrUrl('e2e-center')` = `https://wellness-pass-india.vercel.app/c/e2e-center`, and it is 1024 × 1024 px, ECC M, 4-module white quiet zone.
- **AC-2 Same PNG (CI).** Given the same runner, when `node scripts/center-qr.ts --slug e2e-center --name "E2E Center"` runs and the console PNG for `e2e-center` is fetched, then the two PNGs are byte-identical.
- **AC-3 Same poster.** Given the same slug and name, when the console print page is fetched, then its body equals the script's `e2e-center.html` byte for byte (CI) — on hosted runs, equal after replacing the data-URL payload, and the embedded PNG decodes to AC-1's link.
- **AC-4 Credit line.** Given any poster (script or console), then its visible text contains "Tea + Shake Combo - 1 Credit" (hyphen-minus, verbatim) and does not contain "free" or "Each shake uses 1 credit".
- **AC-5 Unchanged poster parts.** Given any poster, then it keeps: brand line "WELLNESS PASS", the center name as `h1`, the three steps "1. Open the Wellness Pass app." / "2. Tap Check in." / "3. Scan this code.", "Center code: <slug>", `@page size: A5 portrait`, exactly one embedded `data:image/png;base64` image equal to the PNG, no DRAFT line, no phone, member name, balance or date, and no `<script>`.
- **AC-6 Center admin, own center.** Given a center admin signed in with active center X, when they open the "Check-in poster" page, then they see X's name and can get X's PNG (download, file name `<slug>.png`) and print page (new tab); both answer 200.
- **AC-7 Center admin, other center.** Given a center admin of X only, when they request the PNG or print page with `center=<id of Y>` (an existing active center they do not administer), then the answer is 403 with the same body as for a random UUID and as for an inactive center; no poster bytes.
- **AC-8 Platform admin, any active center.** Given a platform admin, when they open an active center's detail page, then a poster control is shown, and the PNG and print page for that center answer 200 whatever the active-center cookie says.
- **AC-9 Inactive center.** Given an inactive center, then its detail page shows no poster control, and both routes answer 403 (same body as AC-7) for every **admitted** admin: a platform admin, or a center admin who still holds another active center. A center admin whose only center is inactive is not admitted to the console (`my_role_assignments` drops inactive centers), so they get 401 (row 2) on the routes and the console's existing no-center/admission handling elsewhere (Q-T4).
- **AC-10 Not signed in / not admitted.** Given no session, when either route is requested, then the proxy redirects to `/login` (no poster bytes). Given a signed-in user who is not admitted to the console (member or staff only), then 401 and no poster bytes. A dead session with its cookie still present is redirected by the proxy to `/login?notice=access_changed` (existing behaviour); no route answers "no session" itself (Q-T2).
- **AC-11 Bad request.** Given `center` missing, empty, repeated-invalid or not a UUID, then 400 before admission (row 1: no DB or Auth read), no poster bytes.
- **AC-12 Name is text, not markup.** Given a center whose name contains `<`, `>`, `&`, `"` or `'`, when the print page is fetched, then the name appears escaped in `<title>`, `h1` and the `alt` text, and the page contains no `<script>` and no unescaped tag from the name. The print response's CSP forbids scripts (`default-src 'none'`).
- **AC-13 Script unchanged otherwise.** Given the script, then its arguments, exit codes (0 written · 2 bad arguments, nothing written), file names (`<slug>.png`, `<slug>.html`), no-network rule and refusal cases are unchanged (the existing `center-qr.test.ts` cases pass with only l.204 edited).
- **AC-14 Nav.** Given a center admin or a platform admin, then the console nav has exactly one link "Check-in poster" → `/console/poster`, directly after "Drinks menu" and before "Credits · soon"; without an active center it is disabled with "Create a center first".
- **AC-15 Not cached, not audited.** Given either route's 200, then `Cache-Control: no-store`; no audit row, ledger row or any DB write is made.
- **AC-16 Staging (manual, R1.1 checklist).** Given the staging test center, when the owner prints the console poster on A5 from desktop Chrome and a real Android phone scans it with the app, then Confirm center opens for that center.

## Functional requirements
- **FR-1 Shared builder.** One pure module `packages/domain/src/qrPoster.ts` owns the QR options, the poster file base name, the HTML template (incl. the credit line) and HTML escaping. `scripts/center-qr.ts` and the web routes both call it; neither holds a copy of the template or the options.
- **FR-2 PNG route.** `GET /console/poster/png?center=<uuid>` returns the center's QR PNG as a download.
- **FR-3 Print route.** `GET /console/poster/print?center=<uuid>` returns the A5 poster HTML inline (opened in a new tab; the user prints with the browser's Print). The page needs no script.
- **FR-4 AuthZ.** Both routes: the center is named explicitly by id (D-30) and must be in the viewer's admitted centers (`access.centers`: platform admin → every active center; center admin → active centers where they hold `center_admin`). The active-center cookie is never read to choose the center and is not required to match (unlike `/console/queue/live` row 5), so a platform admin can fetch any active center's poster from its detail page.
- **FR-5 Data source.** Name and slug come from the matching `access.centers` entry (already read under RLS by admission) — no extra DB read, no service key.
- **FR-6 Entry points.** (a) Nav link "Check-in poster" → `/console/poster` (both roles, `needsCenter`): shows the active center's poster controls. (b) Platform admin center detail `/console/centers/[slug]`: poster controls shown only when `is_active`. Layout, copy and preview are the designer's (ux.md).
- **FR-7 Credit line.** The poster says "Tea + Shake Combo - 1 Credit" (replaces "Tea is free. Each shake uses 1 credit."), in the script and the console alike.
- **FR-8 No writes.** No audit row (owner O-5), no idempotency key, no DB write.

## UX flows & screens
(designer: see ux.md)

## Non-functional requirements
- **Security:** no new anon path; both routes sit under the `/console` proxy matcher (signed-out → `/login`) [Certain: web `proxy.ts` l.22–23, l.37]. AuthZ in the route (FR-4); refusals do not reveal whether a center exists (AC-7, AC-9 one body). The print page is same-origin HTML containing admin-entered text: escaping (FR-1) plus a strict per-route CSP (`default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`) so a missed escape cannot run script (the global CSP allows `'unsafe-inline'` scripts [Certain: web `next.config.ts` l.8]).
- **Privacy:** the poster carries only slug, center name and the public QR link (already on the wall); no person data, no date, no PNG text/time chunks (existing script test l.211–238 applies to both).
- **Performance:** one QR generation per request (1024 px PNG; tens of ms CPU [Likely]); target p95 ≤ 1 s server time on Vercel, not gated. Response sizes ≈ 20–40 KB PNG, ≈ 30–60 KB HTML [Likely]. No rate limit beyond console admission (admins only, no DB write).
- **Caching:** `Cache-Control: no-store` on every answer (per-viewer authZ; matches `/console/queue/live`) [Certain: route l.16].
- **Runtime:** Node.js runtime (`export const runtime = 'nodejs'` in both route files): `qrcode` needs Node `Buffer`/`zlib` through `pngjs`.
- **Accessibility:** controls are real links/buttons with text (designer); the poster `img` keeps its `alt` "Check-in code for <name>".
- **Observability:** route errors go through the existing web Sentry setup; no center name or slug in error messages beyond the UUID the caller sent (scrubber unchanged).

## Data model changes
**None.** Center id, name, slug and `is_active` are already readable by both console roles under RLS (`centers_select`, M 20261201000001 l.194–196; `my_role_assignments` drops inactive centers) [Certain: intent; `packages/domain/src/roles.ts` l.4]. A read-only download needs no table, column, policy, grant, function or audit row. No migration, no down script, no schema lock.

## API / interfaces
### 1. Shared pure builder — `packages/domain/src/qrPoster.ts` (new)
Location: `@wp/domain` (decision 1). Rules respected: the domain package has no dependencies [Certain: `packages/domain/package.json`]; the module imports only `./qr` and `./slug`, never `qrcode`, `Buffer`, `fs` or DOM. It is **not** added to `scripts/sync-domain.sh` (Edge Functions do not need it) [Certain: sync list l.5]. Exported from `packages/domain/src/index.ts` like `qr.ts`.
```ts
/** Options passed to qrcode's toBuffer by every caller (center-qr.ts and the console routes). */
export const CENTER_QR_PNG_OPTIONS = {
  type: 'png', width: 1024, margin: 4, errorCorrectionLevel: 'M',
  color: { dark: '#000000ff', light: '#ffffffff' },
} as const;

/** Poster credit line (owner 21 Dec, R1.1 item 2; text owned by 09 O-7, verbatim). */
export const POSTER_CREDIT_LINE = 'Tea + Shake Combo - 1 Credit';

/** `<slug>` or `<slug>-DRAFT` while QR_BASE_URL_FINAL is false. Throws RangeError on an invalid slug. */
export function centerPosterFileBase(slug: string): string;

/** HTML-escapes & < > " ' (same mapping as center-qr.ts l.49–50 today). */
export function escapePosterHtml(s: string): string;

/** The A5 poster HTML. `name` is trimmed; throws RangeError on an invalid slug or an empty trimmed name.
 *  `pngBase64` is the base64 of the PNG made with CENTER_QR_PNG_OPTIONS from centerQrUrl(slug). */
export function centerPosterHtml(input: { slug: string; name: string; pngBase64: string }): string;
```
- The template is moved verbatim from `scripts/center-qr.ts` l.63–96, with exactly one change: l.91's text becomes `POSTER_CREDIT_LINE`. The DRAFT line stays conditional on `!QR_BASE_URL_FINAL` (dead while true, kept so the script contract is unchanged).
- Callers do the two I/O-bound steps themselves, identically: `png = await QRCode.toBuffer(centerQrUrl(slug), CENTER_QR_PNG_OPTIONS)` and `pngBase64 = png.toString('base64')`. CI AC-2 pins that the two call sites stay equal.

### 2. `scripts/center-qr.ts` (changed)
Imports `qrPoster.ts` through the existing `registerHooks` + dynamic import path (as for `qr.ts`, l.29–30). Keeps argument parsing, `isValidCenterSlug`/`--name` checks and exit codes, `fs` writes, stdout line. Deletes its local `escapeHtml`, options literal and template. Header comment updated (credit line, shared builder).

### 3. Web route handlers (new)
Files: `web/app/console/poster/png/route.ts`, `web/app/console/poster/print/route.ts`, sharing `web/lib/center-poster.ts` (admission + center resolution + PNG generation; starts with `import 'server-only'`, as `web/lib/queue-monitor-logic.ts` does [Certain: grep], so a client import fails the build).
Both: `export const runtime = 'nodejs'`; `GET` only (Next answers 405 for others). Rows checked in order, first match answers:

| Row | Condition | Status | Body |
|---|---|---|---|
| 1 | `center` param missing or not a UUID (case-insensitive, same regex as queue/live l.13); first value only | 400 | refusal R-400 (below) |
| 2 | `getConsoleAccess()` = null (signed in, not admitted) | 401 | refusal R-401 |
| 3 | access error (A-30) | 503 | refusal R-503 |
| 4 | `access.centers` has no entry with that id (other center, unknown id, inactive center) | 403 | refusal R-403, byte-identical for all three |
| 5 | PNG generation throws | 503 | refusal R-503 |
| 6 | PNG route | 200 | PNG bytes; `Content-Type: image/png`; `Content-Disposition: attachment; filename="<fileBase>.png"` |
| 6 | print route | 200 | `centerPosterHtml(...)`; `Content-Type: text/html; charset=utf-8`; no Content-Disposition |

Every answer: `Cache-Control: no-store`. Signed-out requests never reach the handler (proxy redirect, AC-10).

**Refusal bodies (architect ruling Q-T1/Q-T2, 21 Dec; amends decision 4).** Never JSON, never a center name, slug or id, fixed per status (no request data echoed). Only the 403 bodies must be identical across their cases (other / unknown / inactive); 400, 401 and 503 have their own fixed sentence.
- **Print route:** `Content-Type: text/html; charset=utf-8`, a minimal static page built from constants in `web/lib/center-poster.ts`: `<!doctype html>`, `<html lang="en">`, `<meta charset="utf-8">`, `<title>Poster not available · Wellness Pass</title>`, one `h1`, one line of text, one link `<a href="/console">Open the console</a>`; inline `<style>` allowed, no script, no image, no console chrome. It is served on the same path, so it carries the strict print-path CSP (API §4). Copy (ux.md §2e):
  - R-403: h1 "This poster isn't available." · line "Go back to the console, reload the Check-in poster page and try again."
  - R-400: h1 "This poster link isn't valid." · line "Go back to the console and open the poster from the Check-in poster page."
  - R-401: h1 "This account can't open posters." · line "Sign in with a center admin account."
  - R-503: h1 "We couldn't make the poster." · line "Try again in a minute."
- **PNG route:** `Content-Type: text/plain; charset=utf-8`, the h1 sentence of the same code only (e.g. R-403 "This poster isn't available."). A download link cannot show our copy (ux.md §2e accepted limitation). The slug in `filename=` is safe without quoting rules beyond `"…"`: `isValidCenterSlug` admits `[a-z0-9-]` only [Certain: domain `slug.ts`].

### 4. Print-page CSP — `web/next.config.ts` (changed)
Add a second `headers()` entry **after** the global one: `source: '/console/poster/print'`, header `Content-Security-Policy` = the strict policy in NFR Security. Next applies the last matching entry for a duplicated key, so this path gets the strict CSP and every other path keeps today's [Likely: Next docs, "headers" — later entries override earlier ones for the same key; the tester asserts the served header, so a wrong assumption fails CI, not production]. No other config change, except the build fallback in R-2.

### 5. Console pages
- `web/app/console/poster/page.tsx` (new): server component; `requireConsoleAccess()`; uses `access.activeCenter` only for *which* center to show (UI preference); links name that center's id explicitly (D-30). No active center → the designer's empty state. Metadata title per ux.md.
- `web/app/console/centers/[slug]/page.tsx` (changed): poster controls inside `center.is_active` only, naming `center.id` (same pattern as `AddPersonButton` l.81).
- `web/components/console/nav.ts` (changed): one entry `{ kind: 'link', label: 'Check-in poster', href: '/console/poster', roles: ['platform_admin', 'center_admin'], needsCenter: 'Create a center first' }` between "Drinks menu" and the `soon` "Credits" (decision 3).
- Any new presentational component (e.g. `web/components/console/PosterLinks.tsx`) per ux.md; no client JS is required (plain `<a href download>` and `<a target="_blank" rel="noopener">`).

### 6. Dependency changes
- `apps/web/package.json` `dependencies`: `"qrcode": "1.5.4"` (exact, same version as the root devDependency [Certain: root `package.json` l.29]); `pnpm-lock.yaml` gains the `@wp/web` importer entry, no new package resolution [Likely].
- Types: `qrcode` ships no types and the repo has none [Certain: intent]. Add `web/types/qrcode.d.ts`, a minimal `declare module 'qrcode'` with only `toBuffer(text: string, options: {...}): Promise<Buffer>` and a default export (decision 5). Scripts are not typechecked (no root tsconfig; `pnpm typecheck` = per-package) [Certain: root `package.json` l.10], so the script needs nothing.
- **Android E2E APK cache:** `pnpm-lock.yaml`, `package.json` and `packages/**` (non-test) are fingerprint inputs [Certain: `scripts/ci/android-e2e-fingerprint.sh` l.35–37], so 13 causes one cold E2E APK build (~40 min, once). 09 changes `apps/mobile` in the same batch, so R1.1 pays it regardless; whichever merges second rebuilds once more. No native or `app.json` change; `mobile-native-unchanged` stays green.

## Existing code affected
| File | Change | Owner |
|---|---|---|
| `packages/domain/src/qrPoster.ts` | new (API §1) | builder |
| `packages/domain/src/index.ts` | `export * from './qrPoster';` | builder |
| `scripts/center-qr.ts` | use the shared builder; credit line changes via it; l.49–96 replaced (API §2) | builder |
| `apps/web/lib/center-poster.ts` | new (API §3) | builder |
| `apps/web/app/console/poster/png/route.ts`, `.../print/route.ts` | new (API §3) | builder |
| `apps/web/app/console/poster/page.tsx` | new (API §5) | builder |
| `apps/web/app/console/centers/[slug]/page.tsx` | poster controls when active (API §5) | builder |
| `apps/web/components/console/nav.ts` | one entry (API §5) | builder |
| `apps/web/next.config.ts` | print-path CSP entry (API §4) | builder |
| `apps/web/types/qrcode.d.ts` | new (API §6) | builder |
| `apps/web/package.json`, `pnpm-lock.yaml` | `qrcode` 1.5.4 | builder |
| `scripts/tests/center-qr.test.ts` **l.204 only** | `'Tea is free. Each shake uses 1 credit.'` → `'Tea + Shake Combo - 1 Credit'` (owner-approved O-7; the message `'credit line (UX §10)'` may name 13) | tester |
| `apps/web/lib/console-nav.test.ts` **l.128, l.129, l.200, l.201** (full label lists gain "Check-in poster" after "Drinks menu"), **l.189** (title: "directly before Check-in poster") and **l.192** (the "directly before Credits" assertion becomes "Check-in poster directly after Drinks menu"); l.190–191 and the Credits-is-last assertions (l.145–147, l.165, l.211) stay as they are (line numbers per Test strategy §6) | owner-approved O-7 | tester |
| **Existing tests to edit — needs owner approval (Q-T3, pending):** `apps/web/e2e/menu.spec.ts` **l.86** (CA nav links in order) and **l.156–164** (PA nav links in order): add `'Check-in poster'` after `'Drinks menu'` in both lists, nothing else. These 08-B tests list every nav link, so they fail once the entry exists | pending owner OK | tester |
| New tests (tester's choice of files): domain unit for `qrPoster.ts`; Playwright e2e for routes/pages/nav (AC-1…AC-15); `@smoke` row (decision 7) | — | tester |

Not changed: `packages/domain/src/qr.ts` (`centerQrUrl`, `QR_BASE_URL`, `QR_BASE_URL_FINAL`, `QR_HOSTS`, `parseCenterQr`), `/c/<slug>`, `scripts/sync-domain.sh`, `web/proxy.ts`, `web/lib/access.ts`, `web/app/console/queue/live/route.ts`, any migration, Edge Function or mobile file. No test line is edited other than the three files above (`menu.spec.ts` only after the owner's OK).

## Backward compatibility
- **Printed posters keep scanning:** the encoded link is unchanged (D-47). Only the printed credit line changes. Prod has no printed poster yet (no Pondicherry until R1.1) [Certain: roadmap R1.1]; the staging test-center poster may be reprinted at the R1.1 checklist (optional, its QR is unchanged).
- Script CLI, exit codes, file names and no-network behaviour unchanged (AC-13). Anyone running the script after merge gets the new credit line.
- Console: one nav entry added; other entries keep order. Center admins still never reach `/console/centers/[slug]` (l.16 unchanged).
- Rollback: revert the PR (no data, no migration). Mobile behaviour unchanged (the domain export is not used by the app).

## Proposed architecture changes (flag for architecture.md — 13 holds no lock)
1. **D-47 amendment** (append to the D-47 row): "**Amended 2026-12-xx (13-qr-poster, R1.1):** the console produces the same poster: `GET /console/poster/png?center=<uuid>` and `/console/poster/print?center=<uuid>` (center admins for their active centers, platform admins for any active center; center named explicitly and checked against the admitted centers, D-30; 403 for other, unknown and inactive centers alike; no-store; no audit row, read-only). Template, QR options and credit line live once in `@wp/domain` `qrPoster.ts`, used by `scripts/center-qr.ts` and the routes; CI pins byte-equal PNG and HTML for the same slug and name. Poster credit line "Tea + Shake Combo - 1 Credit" (owner 21 Dec)."
2. **Environments & deploy, "Center menus and QR (04)" paragraph:** after the `center-qr.ts` sentence add "From 13 (R1.1) admins download the same PNG and A5 page from the console (`/console/poster`, center detail page; D-47 amended); the script stays for engineers."
3. **Stack, apps/web paragraph:** add "From 13 the console serves center posters (`/console/poster`, routes `png`/`print`, Node runtime, `qrcode` 1.5.4; the print page has its own CSP without scripts)."
4. **Release policy 3 (prod smoke), if decision 7 (a):** "from 13: `/console/poster/png` and `/console/poster/print` without a session → redirect to `/login`, no poster bytes."
5. **Release policy 3 (manual checklist):** "from 13: the owner prints the staging test-center poster from the console on A5 and scans it with the app on a real phone (Confirm center opens)."
No new D-entry: no new rule, only D-47's output gaining a second producer.

## Answers the tester will need
- Fixtures: `e2e-center` / "E2E Center" and `e2e-center-b` / "E2E Center B" exist [Certain: `scripts/seed-fixtures.ts` l.41–42]; fixture center admin `+91 90000 00003` holds `e2e-center` only (l.48), so `e2e-center-b` is AC-7's "other active center". An inactive center for AC-9 must be an `e2e-tmp-*` center the test creates and deactivates (never deactivate a fixture center).
- AC-2/AC-3 byte equality: run the script in the Playwright test on the same runner as `next start` (PR/ephemeral job); on hosted runs assert decode + HTML-minus-data-URL equality only (decision 6).
- AC-12 hostile name: insert an `e2e-tmp-*` center with a name containing `<b>&"'` with the service role in the test (local stack only), then fetch its print page. No console-path case: the create dialog's name rules are not part of 13, and any stored name must be safe (ruling Q-T5).
- The print route's `Content-Security-Policy` header is asserted as served (API §4).
- No test edits other than the lines listed in "Existing code affected".

## Test strategy
Tester, 21 Dec 2026 (Stage 2: strategy only; files are written at the plan's test step, red confirmed in CI per D-44). Facts read at 4866d44.
Data: fixture centers `e2e-center` / "E2E Center" (fixture center admin `+91 90000 00003`, own) and `e2e-center-b` / "E2E Center B" (other active center); fixture platform admin `+91 90000 00004`. Inactive and hostile-name centers are `e2e-tmp-<runId>-*` centers the test creates (service role) and leaves to `deactivateThrowawayCenters`/global-teardown. **No fixture center is ever deactivated.** No member, phone, balance or wallet is read or written; no ledger or audit row is written. Not-admitted (401) users are throwaway `+91 90000 5xxxx` accounts (deletable range, never a membership).
"Local" = PR CI ephemeral stack (`isLocalStack()`); "hosted" = nightly `regression (dev)` and the staging regression. Only `@smoke` rows are prod-safe; nothing else here ever runs against prod.

### 1. Files
| # | File (new unless stated) | Runner / CI job | Purpose |
|---|---|---|---|
| T1 | `packages/domain/src/qrPoster.test.ts` | Vitest / `unit` | builder contract: constants, file base, escaping, template, credit line, imports |
| T2 | `scripts/tests/center-qr-poster.test.ts` | node:test (`run.sh fast`) / `unit` | script after the refactor: AC-4 negatives, FR-1 (script holds no template/options/escape copy) |
| T3 | `apps/web/lib/poster-routes.test.ts` | Vitest / `unit` | both route handlers, API §3 table row by row (harness of `queue-live-route.test.ts`: `getConsoleAccess` mocked, `supabaseServer`/`consoleAdmin` throw if called) |
| T4 | `apps/web/lib/poster-pages.test.ts` | Vitest / `unit` | `/console/poster` page states and the center-detail poster section (harness of `menu-page.test.ts`: page called as an async function, tree walked through `props.children`) |
| T5 | `apps/web/e2e/poster.spec.ts` | Playwright / `web e2e` (+ nightly hosted) | routes and pages on a real stack |
| T6 | `apps/web/e2e/poster-a11y.spec.ts` | Playwright + axe / `web e2e` (+ nightly hosted) | UX-AC-1…16 |
| T7 | `apps/web/e2e/test-utils/poster.ts` | helper | ux.md §4 copy typed (never imported from source), jsqr/pngjs decode + geometry/ECC check (copied from `center-qr.test.ts`), `runScript(slug, name)` (spawns `node scripts/center-qr.ts --out <tmp>`; no network, no keys), `stripDataUrl`, PNG chunk scan |
| T8 | `apps/web/e2e/smoke.spec.ts` (**append only**) | Playwright `@smoke` | prod smoke rows (§5) |
| T9 | `apps/web/lib/console-nav.test.ts` (**append** one describe + the edits in §6) | Vitest / `unit` | AC-14 |

### 2. AC / UX-AC → tests
| AC | Type → file | What is asserted | Local | Hosted (nightly) | Prod smoke |
|---|---|---|---|---|---|
| AC-1 | Playwright T5; Vitest T3 | console PNG (CA, own center) jsQR-decodes to exactly `https://wellness-pass-india.vercel.app/c/e2e-center` (literal, not computed from source); 1024×1024; ECC M from the format bits; 4-module white quiet zone (geometry check as `center-qr.test.ts` l.162–180); no `tIME`/text chunk with a date, phone or name | ✓ | ✓ | — |
| AC-2 | Playwright T5 | **byte equality** `Buffer.equals(consolePng, scriptPng)` for `e2e-center` / "E2E Center" — local only (decision 6, R-1). Hosted branch instead: decoded RGBA pixels identical and same payload (annotated "byte check PR CI only") | ✓ bytes | ✓ pixels | — |
| AC-3 | Playwright T5 | local: print body `===` script `e2e-center.html` (string, byte for byte). Hosted: equal after replacing every `data:image/png;base64,…` payload with a placeholder on both sides. All runs: exactly one data URL, its bytes `equals` the PNG route's bytes from the same server, and it decodes to AC-1's link | ✓ | ✓ | — |
| AC-4 | T1, T2, T5 | visible text contains `Tea + Shake Combo - 1 Credit` (ASCII hyphen-minus, code points checked); no `/free/i`, no `Each shake uses 1 credit` — for the builder output, the script's `.html` and the console print page; `POSTER_CREDIT_LINE` literal pinned | ✓ | ✓ | — |
| AC-5 | T1, T5 | brand `WELLNESS PASS`; one `h1` = name; the three steps in order; `Center code: <slug>`; `@page { size: A5 portrait`; exactly one `data:image/png;base64` image; no `DRAFT`; no `<script`; no `90000`/`+91`, fixture person names, balance words or dates (rules of `center-qr.test.ts` l.211–238 applied to console outputs); `lang="en"`; title `<name> – Wellness Pass check-in` | ✓ | ✓ | — |
| AC-6 | T5, T4 | CA on `/console/poster` sees "E2E Center"; "Download PNG" href = `/console/poster/png?center=<e2e-center id>` with `download`; download event `suggestedFilename() === 'e2e-center.png'`, page URL unchanged; "Open print page…" `target=_blank`, `rel~=noopener`, popup URL `/console/poster/print?center=<id>` answers 200 | ✓ | ✓ | — |
| AC-7 | T3 (matrix), T5 | CA: `e2e-center-b` id, random v4 UUID, inactive `e2e-tmp` id → each 403 on both routes; the three bodies byte-identical per route; no PNG signature, no `WELLNESS PASS`, no name or slug of either center in body or headers | ✓ (inactive: local) | ✓ (b + random) | — |
| AC-8 | T5, T4 | PA with `wp_active_center` = `e2e-center-b`: PNG/print for `e2e-center` → 200, decode = `e2e-center` link (cookie never chooses the center); detail page `/console/centers/e2e-center` shows the section and both hrefs carry `e2e-center`'s id, not the cookie's | ✓ | ✓ | — |
| AC-9 | T5 (local), T4 | `e2e-tmp` center created then deactivated: PA detail page has no "Check-in poster" h2, no "Download QR poster", no "Open print page" (UX-AC-12); both routes 403 for PA and for the fixture CA (same body as AC-7) | ✓ | skip (no tmp centers on hosted dev, D-62 dev growth) | — |
| AC-10 | T5, T8 | signed out (empty storage state, `maxRedirects: 0`): both routes and `/console/poster` → 3xx, `Location` path `/login`, body without PNG signature / `WELLNESS PASS`; signed-in throwaway `5xxxx` user holding only `staff` at an `e2e-tmp` center → 401, no poster bytes (local, one paced sign-in via `pinLoginBudget`) | ✓ | redirect only | ✓ redirect |
| AC-11 | T3, T5 | 400 for: no `center`; `center=`; `center=abc`; `center=<uuid-minus-1-char>`; `center=abc&center=<valid id>` (first value only). Uppercase form of a valid id → 200 (case-insensitive). T3: `getConsoleAccess` not called on a 400 (row 1 precedes admission) | ✓ | ✓ | — |
| AC-12 | T1, T5 (local) | T1: `escapePosterHtml` maps `& < > " '` → `&amp; &lt; &gt; &quot; &#39;` (`&` first, no double escape); `centerPosterHtml` with name `E2E Tmp <b>&"' x` puts the escaped form in `<title>`, `h1`, `alt`, raw `<b>` nowhere. T5: center `E2E Tmp <runId> <b>&"' x` inserted by service role (`e2e-tmp-*`, tracked for teardown; ≤ 80 chars, passes the DB CHECK) → print body has the escaped form 3×, no raw `<b>`; in the browser `h1.textContent` = raw name, `b` element count 0, `script` count 0, no dialog; local: body `===` script output for the same name. `Content-Security-Policy` of the print 200 **equals exactly** `default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` (one header value), and `/console/poster` (page) and `/console/poster/png` still carry the global CSP (so the path entry did not leak) | ✓ | CSP + escaping by T1 only | — |
| AC-13 | existing `scripts/tests/center-qr.test.ts` (l.204 edited only), T2 | all existing cases unchanged and green; T2 adds: script output credit line negatives (AC-4), `scripts/center-qr.ts` source has no `<!doctype`, no `escapeHtml`, no `errorCorrectionLevel` literal and imports `qrPoster` (FR-1, no copy) | ✓ | — | — |
| AC-14 | T9, T5 | §6 edits + new describe: exactly one entry `{kind:'link', label:'Check-in poster', href:'/console/poster', roles:['platform_admin','center_admin'], needsCenter:'Create a center first'}`; in `NAV_ITEMS` directly after "Drinks menu" and directly before "Credits"; both roles with center → link, without → disabled "Create a center first". T5: on `/console/poster` the link has `aria-current="page"` | ✓ | ✓ | — |
| AC-15 | T3, T5 | every answer (200 and 400/401/403/503) `Cache-Control: no-store`; T3: no `consoleAdmin`/`supabaseServer` call, no idempotency key; T5 local: `memberWriteCounts()` (memberships, ledger, audit) identical before and after a run of 200s and refusals on both routes | ✓ | headers | — |
| AC-16 | manual (R1.1 checklist) | print on A5 from desktop Chrome, scan with staging APK → Confirm center | — | — | — |

API §3 route matrix in T3 (both routes, each row): 1 → 400 · 2 (`getConsoleAccess` null) → 401 · 3 (access error) → 503 · 4 (id ∉ `access.centers`: other, unknown, inactive) → 403, identical bodies · 5 (`qrcode` `toBuffer` mocked to reject) → 503 · 6 → 200 with exact `Content-Type`/`Content-Disposition: attachment; filename="e2e-center.png"` (PNG) or `text/html; charset=utf-8` and no `Content-Disposition` (print). Refusals: `text/plain; charset=utf-8` (see open item Q-T1), never JSON, never a center name/slug. Module exports `runtime === 'nodejs'` and `GET` only. PA case: `access.activeCenter` = B, request A ∈ centers → 200 for A.

UX-ACs (T6 unless stated; CA storage, `e2e-center`):
| UX-AC | How |
|---|---|
| 1 | focus h1 → Tab → "Open print page (opens in a new tab)" → Tab → "Download PNG"; 2 px green ring (`focusRingOfActive` pattern of `console-a11y.spec.ts`); Enter opens popup / starts download |
| 2 | `getByRole('link', {name, exact})` + `toHaveAccessibleDescription` with the two exact hints; nav `aria-current` |
| 3 | img alt exactly `Check-in code for E2E Center` on page and print page; every `img` has `alt` |
| 4 | one h1 "Check-in poster", `tabindex="-1"`, first heading; `<title>` "Check-in poster · Wellness Pass" |
| 5 | accessible name contains "opens in a new tab" from visible text; `target="_blank"`, `rel` contains `noopener` |
| 6 | open print page by Enter, close the popup, `toBeFocused()` still on the link (approximation of a real tab switch) |
| 7 | = AC-6 download + jsQR decode of the saved file |
| 8 | = AC-3 + `lang="en"`, title, one h1, no `script` (T5) |
| 9 | `page.route('**/console/poster/png*', abort)`: `role="alert"` with "We couldn't load the code preview.", leading "!" `aria-hidden`, "Try again" Tab-reachable, both actions still enabled |
| 10 | `context.setOffline(true)`: offline line once under the intro, both actions `aria-disabled="true"`, still focusable, pressing sends no request (no download/popup within 1 s); back online → enabled without reload |
| 11 | T4 only (unit render with `activeCenter: null`): h1, the dashed-card copy, "Go to Centers" → `/console/centers`, no img/actions/"How to print". Not in e2e: it needs every active center deactivated, which would deactivate fixture centers |
| 12 | = AC-9 (inactive, local) + AC-8 (active, hrefs name the page's center id) |
| 13 | print refusal for other / inactive / unknown id: same body, no name, no slug; PNG route: no image. Shape depends on Q-T1; the "no session" case follows AC-10 (redirect), see Q-T2 |
| 14 | `boundingBox` ≥ 48 × 48 for each action at 1024 and 360 px (page and detail section); contrast via axe `color-contrast` |
| 15 | viewport 320 px + root `font-size: 200%` (emulated text zoom, as earlier features): `scrollWidth ≤ clientWidth`, order preview → Open print page → Download PNG → How to print → note by `boundingBox().y`, no `text-overflow` truncation |
| 16 | axe (`@axe-core/playwright`, WCAG 2.1 A/AA tags) **0 violations of any impact** on: poster page success, preview-error, offline, the PA detail page with the section, and the print refusal page (if HTML, Q-T1). No-center state: unit only (UX-AC-11) |
| 17 | manual (R1.1 checklist, with AC-16) |

### 3. Red expectations (recorded in the tester handoff with the CI run id)
T1 `Cannot find module './qrPoster'`; T2 credit line still "Tea is free…" and the template still in the script; T3/T4 `Cannot find module` for the route/page modules; T5/T6 404 on `/console/poster*`, nav link missing; T9 new describe fails (no entry) and the edited full-list lines fail (no "Check-in poster"); `center-qr.test.ts` l.204 fails (old line). The §5 smoke rows are **pins, green on arrival** (the proxy already redirects every signed-out `/console/*`), recorded as pins, not as red tests (08-A precedent).

### 4. Nightly regression
T5 and T6 join `regression (dev)` automatically (every non-smoke spec runs hosted): read-only cases with the fixture CA/PA (AC-1, AC-2 pixel branch, AC-3 placeholder branch, AC-4–8, AC-10 redirect, AC-11, AC-14, AC-15 headers, UX-AC-1–10, 13–16). Local-only (skipped hosted, with reason): tmp-center cases (AC-9, AC-12 e2e half, inactive part of AC-7), the 401 throwaway sign-in, `memberWriteCounts`, byte equality. No new timing gate (p95 ≤ 1 s not gated, NFR). No DB, functions or Maestro test (no migration, no Edge Function, no mobile change).

### 5. Prod smoke (architecture flag 4)
Appended to `smoke.spec.ts`, `@smoke`, no sign-in, read-only, safe for prod: `GET /console/poster`, `/console/poster/png?center=00000000-0000-4000-8000-000000000000`, `/console/poster/print?center=<same>` with `maxRedirects: 0` → 302/303/307/308 with `Location` path `/login`; body has no `\x89PNG` signature, no `WELLNESS PASS`, no `Check-in code for`. No real center id is used on prod.

### 6. Existing test lines edited (exact; nothing else changes)
1. `scripts/tests/center-qr.test.ts` **l.204**: `'Tea is free. Each shake uses 1 credit.'` → `'Tea + Shake Combo - 1 Credit'`, message `'credit line (UX §10; 13 P-1)'` (owner-approved O-7).
2. `apps/web/lib/console-nav.test.ts` (owner-approved O-7): **l.128, l.129** add `'Check-in poster'` after `'Drinks menu'`; **l.200, l.201** (the spec says l.199–200; l.199 is the `for` line) the same; **l.189** title → `"Drinks menu" directly after "Settings" and directly before "Check-in poster"`; **l.192** → `expect(labels.indexOf('Check-in poster'), 'before Check-in poster').toBe(labels.indexOf('Drinks menu') + 1)`. l.190, l.191 unchanged. Unchanged and still true: l.145–147, l.165, l.211 (Credits last), l.208–210, l.216 (uses `want`), l.141 (its title lists labels but the assertion uses `PA_LABELS`).
3. **Not approved yet — needs the owner (Q-T3):** `apps/web/e2e/menu.spec.ts` **l.86** (CA nav links in order) and **l.156–164** (PA nav links in order) assert the full list of nav *links*; "Check-in poster" is a link, so both 08-B tests fail once the entry exists. Proposed: add `'Check-in poster'` after `'Drinks menu'` in both lists, nothing else.
Checked and unaffected: `audit-log.spec.ts` l.364–367 (relative position), `console-settings.spec.ts` l.148–153 (one "soon" item), `console-shell.spec.ts` (per-label checks), `console-a11y.spec.ts` (focuses triggers directly; detail-page axe now also scans the new section, as intended), `domain-sync.test.sh` (qrPoster not synced), `tv.spec.ts`/`smoke.spec.ts` CSP checks (other paths).

### 7. Testability IDs for the builder
| ID | Element | Screen |
|---|---|---|
| `poster-preview` | the 240 × 240 preview box (container of the `img` or of the error card) | `/console/poster` (size before load, no layout shift, scope of the error card) |
Everything else is selected by role, name or text.

### 8. Open items (tester → architect/designer/owner)
- **Q-T1 Refusal body shape (contradiction).** API §3: refusals are `text/plain` fixed sentences. ux.md §2e / UX-AC-13 / UX-AC-16: the print refusal is a page with `<title>` "Poster not available · Wellness Pass", h1 and a link "Open the console" (and axe runs on it). Plain text cannot have a title, h1 or link. Proposal: print route refusals = minimal static HTML (strict CSP, no name/slug), PNG route refusals = `text/plain`. Tests wait for the ruling.
- **Q-T2 "No session" in UX-AC-13 and §2e** is unreachable: the proxy redirects signed-out `/console/*` to `/login` (AC-10). Tests follow AC-10; UX-AC-13's "no session" clause should be dropped. Likewise §2e "same answer" for malformed id / ended session vs spec statuses 400/401/403: the tests pin identical bodies only within 403 (AC-7); ruling needed if 400/401 bodies must equal 403's.
- **Q-T3** `menu.spec.ts` l.86 and l.156–164 must change (§6 item 3); the spec's "No other test line is edited" is wrong without that approval.
- **Q-T4 AC-9 "403 for every role".** A center admin whose only center is inactive is not admitted (`access.ts`), so they get 401 (row 2), not 403. Tests pin 403 for the fixture CA and PA, 401 for that case; suggest rewording AC-9.
- **Q-T5** AC-12 says create the hostile center "through the console"; the test inserts it with the service role (the console create dialog's name rules are not part of 13, and a name it refuses still has to be safe). Say if a console-path case is wanted.
- **Not automatable:** AC-16, UX-AC-17 (print + real phone scan, manual); UX-AC-6 is approximated (popup closed, focus kept); UX-AC-15 text zoom is emulated by root font size; UX-AC-11 and the no-center axe of UX-AC-16 are unit-only (e2e would deactivate fixture centers).

## Decisions (owner 21 Dec 2026 18:54 IST: all recommendations)
1. Builder in `@wp/domain` `qrPoster.ts`, pure; each caller calls `qrcode` itself (a).
2. 13 owns `POSTER_CREDIT_LINE` with 09's text verbatim; no merge-order dependency (a).
3. Nav "Check-in poster" directly after "Drinks menu", before "Credits · soon" (a).
4. Refusals are fixed copy, never JSON (a). **Amended by architect ruling Q-T1 (21 Dec):** print route = minimal static HTML page, PNG route = `text/plain` (API §3).
5. Minimal local `apps/web/types/qrcode.d.ts` (a).
6. PNG byte equality in PR CI only; hosted runs compare the decoded link and the HTML outside the data URL (a).
7. Prod smoke row: both routes without a session → redirect to `/login` (a).
8. Pre-approved build fallback: `serverExternalPackages: ['qrcode']` only, if `pnpm build` fails on `qrcode`.

## Architect rulings on the Test strategy open items (21 Dec)
- **Q-T1 Refusal shape:** print route refusals = minimal static HTML page (title, h1, one line, "Open the console" link, strict print-path CSP); PNG route refusals = `text/plain`. Exact bodies in API §3; ux.md §2e and UX-AC-13/UX-AC-16 hold; axe runs on the R-403 page.
- **Q-T2 No session / same answer:** signed-out and dead-session requests are redirected by the proxy (AC-10); the "no session" case is removed from ux.md §2e and UX-AC-13. Identical bodies are required only across the 403 cases; 400, 401 and 503 have their own fixed sentences (no oracle: they depend only on the id's format, the viewer's admission and server health, not on whether a center exists).
- **Q-T3 `menu.spec.ts`:** listed under "Existing code affected" as needing owner approval (pending); the coordinator asks the owner.
- **Q-T4 AC-9:** reworded: 403 for admitted admins only; a center admin with no active center is not admitted (401 on the routes).
- **Q-T5 Hostile name:** service-role insert in the test, local stack only; no console-path case.

## Risks & areas of concern (ranked)
1. **R-1 PNG bytes differ by runtime.** `pngjs` deflates with Node's `zlib`; a different Node/zlib build on Vercel may give different bytes for the same image [Likely-possible]. The decoded QR, pixels and HTML are unaffected. Control: byte equality pinned in CI (same runner); hosted checks compare decode + HTML minus data URL (decision 6). If the owner wants hosted byte equality, the routes would have to stop using zlib (not proposed).
2. **R-2 `qrcode` in the Next server bundle.** `qrcode`'s Node entry requires renderer modules statically [Likely: bundles fine]. If `pnpm build` fails on it, the pre-approved fallback is exactly `serverExternalPackages: ['qrcode']` in `next.config.ts` and nothing else (no other workaround without the architect).
3. **R-3 Stored markup via center name.** Names are admin-entered and rendered into same-origin HTML. Controls: escaping in one place (FR-1), the strict print-path CSP (no script even if escaping were missed), AC-12. If Next did not apply the path-specific header, AC-12's header assertion fails in CI.
4. **R-4 Copy drift with 09.** 09 introduces the same string in mobile copy; 13 holds it in `POSTER_CREDIT_LINE`. Both pin the literal in tests, so a wording change must change both (decision 2). No merge-order dependency.
5. **R-5 Nav growth and 12.** 12 (platform admins, R1.1-B) may add console nav or people UI; it rebases on 13 and edits the full-list lines again (owner-approved pattern per feature).
6. **R-6 Print fidelity.** A5 `@page` is honoured by desktop Chrome; other browsers/printers may scale. Manual AC-16 on the owner's printer; out of scope to support others.
7. **R-7 Stale page.** A center deactivated or an admin role removed while the page is open → the link answers 403 plain text in a new tab or a failed download. Fail-closed, accepted; copy in ux.md.

## Out of scope
PDF, SVG, other paper sizes, bulk or all-centers posters · logo/branding changes · posters for inactive centers · member-facing or TV QR · a new QR domain or `QR_HOSTS` change · audit rows for downloads · any migration or Edge Function change · a center name on `/c/<slug>` · staff (Android) access to the poster · hosted byte equality of PNGs (R-1).

## Sizing
S–M, ≈ 2 working days: domain module + script refactor (½ d), routes + CSP + deps (½ d), pages/nav per ux.md (½ d), tests and CI (½–1 d, tester). One cold E2E APK build.
