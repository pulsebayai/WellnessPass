# Intent: Check-in and combined tea + shake order
Author: Sid Krishnaraj (owner) / drafted by sdlc-planner · Status: approved (owner, 6 Dec 2026) · Date: 2026-12-05
Roadmap item: 04-checkin-order · Release: R1 · Moves product metric: Median QR check-in → queue entry < 60 s

## Problem
Today a member walks in, is looked up in the paper register, says their tea flavor and shake out loud, and a credit is stamped by hand. The tea and shake counters look the member up again, and nobody can say who came first at peak (PRD §2) [Certain]. Cost: slow arrival, unclear serving order, and credits that do not reconcile to drinks. After 03 every member has a per-center wallet on Android, but nothing consumes credits: the `debit` type is reserved and refused by `credit_ledger_reserved_types` (D-35) [Certain]. 05 (staff queue) and 06 (TV) have nothing to show until a visit with orders and a token exists [Certain]. The < 60 s check-in metric has no baseline and no way to be measured [Certain].

**PRD vs architecture:** PRD §6/§11 say "debit 1 credit when the shake is served". **D-03 supersedes this:** exactly 1 credit is debited when the combined order is **accepted**; no-shows stay debited unless staff refund (05). PRD acceptance test "serving consumes the credit exactly once" is read as "acceptance consumes it exactly once" [Certain].

## Proposed outcome
**Milestone 04-A: schema + check-in function + QR (mergeable alone; holds every 04 migration)**
- **Center QR:** an https link that carries only the immutable center slug (D-25), e.g. `https://<web domain>/c/<slug>`. No member identity, balance or secret (PRD §13.5) [Certain]. Because it is an https link, phone-camera / Android App Links scanning can be added later without reprinting. Each center gets a printable QR (how it is produced: Q4).
- **Seeded drink menu per center:** tea flavors, temperature preference, a "Surprise me" (random flavor) option, shake choices. Filled by migration/admin script now; 08 adds the edit screen (O-2). Items can be inactive so 08 never has to delete [Likely].
- **Visit + 2 orders:** one check-in creates one visit with a tea order (`queued`) and a shake order (`locked`) (order states in architecture.md). Tea-only is impossible: a visit without its shake order is refused by the DB (architecture: tea-only rejected by constraint) [Certain]. Queue order = accepted time within center/counter (QUE-01).
- **Token (O-3):** one token per visit, per center, sequential, resetting at center-local midnight (e.g. `012`); the same number follows tea then shake. Format lives in `@wp/domain` [Likely].
- **One server call, one transaction (D-22):** a member-facing Edge Function + one service-role SQL function that, for the caller and the scanned center: checks the center exists and is active; checks an **active** membership there (not paused, D-17); checks no active visit at that center (CHK-01, one active visit per member per center); locks the membership row and checks balance ≥ 1; writes the visit, both orders, the token, **exactly 1 `debit` ledger entry** referencing the visit, and exactly 1 audit row (no name or phone, D-23). All or nothing. The reserved-type trigger is narrowed to allow `debit` only; `refund` stays reserved for 05 [Likely].
- **Idempotency:** the app creates one key per order attempt and reuses it on retry. Double-tap, network retry or a lost response gives the same visit and token and no second debit. A different key while a visit is active gets `active_visit_exists` and the existing token [Likely].
- **Refusals (each a stable error code the app maps to a message):** unknown slug, deactivated center, no membership at this center, paused ("Paused at <center>. Please speak to the center admin."), 0 credits ("No credits left at <center>. Ask the center admin to add your plan."), active visit exists ("You're already checked in, token 012."). Each blocked message names the center and a recovery path (PRD §11). Nothing is written on a refusal [Certain].

**Milestone 04-B: member Android check-in (new native APK, O-1)**
- **Scan** with an in-app scanner (`expo-camera`). This is a native change: one new EAS **build**, not an EAS Update; every member, staff and test device must install the new APK (staff use the same app) [Certain]. Runtime version bump so old APKs stop receiving JS updates they cannot run [Likely].
- **Confirm center:** after the scan the app shows the scanned center's name (and that it is not the member's currently selected center, if different) with that center's balance and status, before anything is ordered (PRD §13.4). Ordering switches the member's active center to the scanned one [Likely].
- **Order:** pick tea flavor (or Surprise me) and temperature, pick a shake, review "1 credit from <center>", submit once. The submit button is disabled until the server answers (architecture: no optimistic orders).
- **Status screen (O-4):** token, tea state, shake state ("Waiting for tea" while locked), center name. Pull-to-refresh plus periodic refresh while the screen is open; Realtime comes with 05/06. Reopening the app during an active visit returns to this screen [Likely].
- **Wallet:** the debit appears in the 03 history at that center as a visit entry; balance drops by 1.

## Users & systems affected
Members (Android, incl. staff in Member view) · center admins (debits visible in member detail; printed QR) · Supabase schema/RLS (visits, orders, menu, token sequence, debit enablement, idempotency), new Edge Function + SQL function, `@wp/domain` (token format, order states, error codes), mobile app (scanner, confirm, order, status; `expo-camera`; new APK), web (QR link route `/c/<slug>` at minimum a landing page, Q4), fixture + volume seeds, nightly timing check, pgTAP/Deno/Playwright/Maestro suites, architecture.md (04 holds the lock).

## Success metrics
1. **Credit accuracy:** per center and overall, count(`debit` entries) = count(accepted visits); every debit references exactly one visit and every visit exactly one debit (DB-enforced unique reference + pgTAP reconciliation on fixture and volume seeds). Balance shown = SUM(ledger) after check-in.
2. **Idempotency + races:** the same request 5× (sequential and concurrent) → 1 visit, 2 orders, 1 debit, 1 audit row, same token to every caller. Two different keys concurrently for one member at one center → 1 visit, the other `active_visit_exists`. Balance 1 + concurrent attempts → never below 0 (pgTAP/Deno).
3. **Guards:** each refusal (unknown/deactivated center, no membership, paused, 0 credits, active visit, tea-only payload) returns its code and writes nothing (pgTAP + Deno). Member at A + B: check-in at A debits A only, B unchanged (PRD §13.5).
4. **Isolation:** the 02/03 pgTAP matrix extended to every 04 table/view: a member reads only their own visits/orders; staff/admin@A see 0 rows of B; clients cannot write visits, orders or ledger directly; coverage guard passes.
5. **Tokens:** unique per center per center-local day; sequential; resets at local midnight; two centers on the same day may both have `001` (pgTAP with fixed clock/time zone).
6. **Check-in < 60 s (product metric), measured two ways:** (a) instrumented: the app records elapsed time from QR decode to the server's acceptance response and sends it with the request; the server stores it on the visit, so median per center/day is a query [Likely; architect decides storage, it is not personal data]; (b) staging stopwatch once on a real Android phone: scan → token on screen ≤ 60 s for a first-time order. Server time for the check-in call p95 ≤ 1.5 s (pinned as D-43) and DB execution p95 ≤ 50 ms on the volume seed [Likely; architect confirms]. Baseline: the paper arrival time must be measured at the center before the pilot (product.md); 04 does not supply it.
7. **App flow (B):** Maestro + jest-expo cover scan → confirm → order → status, each refusal message, retry after a dropped response (same token), and camera-permission denial. Maestro cannot point a camera at a QR, so the scanner hands its URL to one testable entry point that flows can drive (deep link or test hook; Q8).
8. **No regression:** all 01–03 tests pass except the intentional changes below.

## Constraints
Members are Android only in R1 (no iOS, no member web) · `expo-camera` forces a new APK; sideload distribution, so rollout to devices is manual · 04 holds the **schema lock** and the **architecture lock** (roadmap "Arch change? no" is wrong: debit enablement, visit/order/token model and the QR URL are architecture) · D-14 grants + A-37 sequence revokes on every table; ledger-family rules (D-35, D-38) apply to the new debit; visits/orders follow the never-deleted rule if they are referenced by the ledger [Likely] · privileged writes only through Edge Function + one SQL function (D-22); 03+ `auth.uid()` policies add `not pin_change_pending()` (D-34) · ledger append-only: credits change only through ledger entries, never UPDATE/DELETE · center slug immutable (D-25); the QR never encodes anything else · TV-safe data only in anything 06 will read (token, counter, state) · fixtures `+91 90000 0xxxx`, "E2E Member …"; tests that debit use the never-deleted pool `+91 90000 6xxxx–9xxxx` with their own grants and never touch fixture wallets · DB/function/e2e tests in CI only (D-08) · Edge Function logs: fixed text, codes, UUIDs only (D-32).

## Behaviour that must not change
Sign-in, lockout, forced PIN change · staff mode is the default on mobile; Member view switch · 03 wallet: per-center balance, history, center switcher, paused display · 03 admin console flows (members, grants, voids, opening balance, pause/resume, consent) and their isolation · audit append-only · `/tv/demo` placeholder · 01–03 tests stay green.
**Intentional changes:** member home gains a "Check in" action · wallet history and admin member detail show `debit` entries (new label) · the reserved-type trigger allows `debit` · the APK changes (new build, camera permission).

## Out of scope
Staff tea/shake queues, state transitions, "Done with tea", shake unlock, counter switch (05) · cancel, no-show handling, manual refund (05) · TV board and Realtime (06) · guest/single visit, admin override, audit view (07) · admin UI for flavors, counters, plan templates; queue monitor (08) · iOS, member web, Play Store · phone-camera/App Links opening the app (later; the link format allows it) · offline ordering/queueing (later roadmap) · queue priority/reorder (strict FIFO) · push notifications.

## Decisions (owner, 5–6 Dec)
- **O-1 Scanning:** in-app scanner (`expo-camera`), one new native APK via EAS build, installed on all member/staff/test devices. The QR is an https link with the immutable center slug only, so camera/App Links scanning can come later without reprinting. A printable QR per center is required (production method: Q4).
- **O-2 Menu:** small seeded per-center menu (tea flavors, temperature, random flavor; shake choices) by migration/admin script; 08 adds the admin edit screen.
- **O-3 Tokens:** one token per visit, per center, resetting daily at center-local midnight; the same number follows tea then shake.
- **O-4 Member status:** token + order state with pull-to-refresh/periodic refresh; Realtime push with 05/06.

- **O-5 Visit end before 05 (Q1 → a):** accepted — on dev a member cannot check in twice at the same center until 05 lets staff complete the visit; tests use fresh pool members. The guard is not narrowed to "today's visits".
- **O-6 QR production (Q4, part):** a script generates a printable QR per center now; a console screen may come later. The final web domain in the link is still open (owner) and must be fixed before any QR is printed.
- **O-7 Camera denied (Q5 → explain + Open Settings only):** no "pick from my centers" fallback.
- **O-8 Scanner test entry (Q8 → test build only):** the entry that injects a scanned link exists only in the E2E/test build profile, never in the APK members install.
- **O-9 Admin/staff as member (Q9 → yes):** a member-initiated check-in debit on one's own membership is allowed in Member view; D-41 is unaffected.
- **O-10 Scope split:** approved as 04-A (schema + server) / 04-B (Android app, one APK), with the day-7 tripwire in Planner notes.

## Open questions (for the spec)
- **Q1 Ending a visit before 05:** nothing in 04 completes a visit, so on dev a member cannot check in twice at a center until 05 lets staff complete it. Options: (a) accept it (tests use fresh pool members); (b) a dev-only admin script; (c) the active-visit guard counts only visits from the current center-local day (also handles abandoned visits after 05). Owner choice; (c) changes product behaviour.
- **Q2 Counters:** one tea counter + one shake counter per center in R1, fixed (08 configures)? [Likely]
- **Q3 Time zone source** for the daily token reset: `centers.timezone` (architecture lists it) — confirm it exists and is required; default `Asia/Kolkata`. Token width and what happens after 999.
- **Q4 QR production:** printable PDF/PNG per center from the admin console (center detail) or a script for now? Which web domain goes in the link: prod domain is not fixed yet, and a printed QR cannot change, so the domain must be final before printing (or the path redirects).
- **Q5 Camera permission denied:** explain + open Settings only, or also a fallback "pick a center from my memberships"? A fallback weakens the "you are at the center" signal (already weak: a static QR can be photographed; the debit is the deterrent) [Uncertain].
- **Q6 Offline / lost response:** no offline queue; on failure the app keeps the same key and offers "Try again"; on reopen it asks the server for an active visit. Confirm.
- **Q7 Random flavor:** resolved by the server at acceptance (staff see a concrete flavor) or shown to staff as "Surprise me"?
- **Q8 Testing the scanner:** a deep link / test-only entry that injects the scanned URL in Maestro builds; is it acceptable in the shipped APK (it only identifies a public center) or dev-build only?
- **Q9 Admin/staff as member:** D-41 bars admins writing to their own membership; a member's own check-in debit is member-initiated, so it is allowed for staff/admins in Member view [Likely]. Confirm.
- **Q10 Refresh interval** for the status screen (e.g. 10 s while foregrounded) and data cost on mobile data.
- **Q11 Menu content:** the actual flavors, temperatures and shakes for the test center and Pondicherry (owner supplies; not a 04-A blocker, seed placeholders first).

## Planner notes
Scope is **larger than ~2 weeks** [Likely]: new tables + the first debit path (risky, never batched under D-44), a new Edge Function, QR generation, a native dependency and APK rebuild, four new mobile screens, and Maestro camera workarounds. For comparison, 03 (no native change) needed two milestones plus a fix PR (#36, #41, #43). Proposed split, as 03: **04-A** schema (menu, visits, orders, tokens, debit enablement), SQL + Edge Function, QR link + printable output, seeds, pgTAP/Deno; mergeable alone and testable without the app. **04-B** app: `expo-camera`, new APK, scan → confirm → order → status, Maestro; no migrations. Tripwire: if 04-A is not merged by day 7, 04-B becomes roadmap row 04b (roadmap change → proposal to the orchestrator). Q1 and Q4 (domain) should be settled at the intent gate because they change the schema and the printed QR.
